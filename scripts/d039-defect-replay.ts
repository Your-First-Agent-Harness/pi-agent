/**
 * D39 Demo：真实仓库缺陷修复回放（离线 faux，零 token）。
 *
 * 运行：npm run demo:d039
 *
 * 在临时目录放一个带缺陷的最小「仓库副本」：math.js 的 add 被误写成减法，
 * node:test 用例因此失败。faux 脚本按真实修复节奏驱动 Agent：
 *
 *   1. bash 跑测试 —— 红（exit 1）
 *   2. read 定位缺陷文件
 *   3. edit 第一次尝试失败（oldString 不存在）—— 录屏里的「失败重试」
 *   4. edit 用精确 oldString 修复，返回 unified diff
 *   5. bash 再跑测试 —— 绿（exit 0）
 *   6. assistant 总结
 *
 * 脚本结尾自检四个关键证据，缺任一证据则以非零码退出。
 */

import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentLoop } from "../src/agent/agent-loop.ts";
import { NodeExecutionEnv } from "../src/tools/execution-env.ts";
import { NodeShellEnv, createBashTool } from "../src/tools/bash-tool.ts";
import { createReadTool } from "../src/tools/read-tool.ts";
import { createEditTool } from "../src/tools/edit-tool.ts";
import { createFauxProvider } from "../src/ai/faux.ts";
import {
  assistantTextMessage,
  toolCallBlock,
  userTextMessage,
  type AssistantMessage,
  type ToolResultMessage,
} from "../src/ai/types.ts";

const BUGGY_MODULE = `// 最小仓库副本：add 被误写成减法
export function add(a, b) {
  return a - b;
}
`;

const TEST_FILE = `import { test } from "node:test";
import assert from "node:assert/strict";
import { add } from "./math.js";

test("add returns the sum of two numbers", () => {
  assert.equal(add(2, 3), 5);
});
`;

function toolResponse(name: string, args: Record<string, unknown>, id: string): AssistantMessage {
  const message = assistantTextMessage("", "toolUse");
  message.content.push(toolCallBlock(name, args, id));
  return message;
}

function resultText(result: ToolResultMessage): string {
  return result.content
    .map((block) => (block.type === "text" ? block.text : ""))
    .join("\n");
}

function excerpt(text: string, maxLines = 6): string {
  const lines = text.split("\n");
  const head = lines.slice(0, maxLines).join("\n");
  return lines.length > maxLines ? `${head}\n... (${lines.length - maxLines} more lines)` : head;
}

async function main(): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "pi-agent-d039-"));
  const evidence = { red: false, editError: false, diff: false, green: false };
  try {
    await writeFile(join(root, "math.js"), BUGGY_MODULE);
    await writeFile(join(root, "math.test.js"), TEST_FILE);

    const env = new NodeExecutionEnv();
    const tools = [
      createBashTool(new NodeShellEnv()),
      createReadTool(env),
      createEditTool(env, root),
    ];
    const testCommand = `cd '${root}' && node --test`;
    const provider = createFauxProvider([
      toolResponse("bash", { command: testCommand }, "c1"),
      toolResponse("read", { path: join(root, "math.js") }, "c2"),
      // 第一次编辑：oldString 是「以为的样子」，文件里并不存在 —— 必然失败
      toolResponse(
        "edit",
        { path: "math.js", oldString: "return a + b;", newString: "return a + b; // fixed" },
        "c3",
      ),
      // 第二次编辑：按 read 到的真实内容精确替换
      toolResponse(
        "edit",
        { path: "math.js", oldString: "return a - b;", newString: "return a + b;" },
        "c4",
      ),
      toolResponse("bash", { command: testCommand }, "c5"),
      assistantTextMessage("缺陷已修复：add 恢复为加法，测试全部通过。"),
    ]);

    const stream = agentLoop(
      [userTextMessage("math.js 的测试挂了，定位并修复它，修完重新跑测试确认")],
      { systemPrompt: "system", messages: [] },
      { tools },
      undefined,
      (messages, signal) => provider.complete(messages, { signal }),
    );

    for await (const event of stream) {
      if (event.type === "tool_execution_start") {
        console.log(`\n▶ ${event.toolName} ${JSON.stringify(event.args)}`);
      } else if (event.type === "tool_execution_end") {
        const text = resultText(event.result);
        if (event.result.isError) {
          evidence.editError = event.result.toolName === "edit";
          console.log(`  ✗ error: ${excerpt(text, 3)}`);
        } else {
          console.log(`  ✓ ok:\n${excerpt(text, 8).split("\n").map((line) => `    ${line}`).join("\n")}`);
        }
        if (event.result.toolName === "bash") {
          if (text.includes("exit code: 1")) evidence.red = true;
          if (text.includes("exit code: 0")) evidence.green = true;
        }
        if (event.result.toolName === "edit" && text.startsWith("--- a/")) {
          evidence.diff = true;
        }
      }
    }
    const added = await stream.result();
    const finalMessage = added.at(-1);
    if (finalMessage?.role === "assistant") {
      console.log(`\n最终回复: ${finalMessage.content.map((b) => (b.type === "text" ? b.text : "")).join("")}`);
    }

    console.log("\n修复后 math.js:");
    console.log(await readFile(join(root, "math.js"), "utf8"));

    const checks = [
      ["首次测试为红", evidence.red],
      ["首次 edit 失败并回喂错误", evidence.editError],
      ["二次 edit 返回 unified diff", evidence.diff],
      ["末次测试为绿", evidence.green],
    ];
    for (const [label, ok] of checks) {
      console.log(`${ok ? "✓" : "✗"} ${label}`);
    }
    if (checks.some(([, ok]) => !ok)) {
      process.exitCode = 1;
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

void main();
