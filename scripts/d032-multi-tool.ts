/**
 * D32 Demo：多工具协作修复工作区（离线 faux，零 token）。
 *
 * 运行：npm run demo:d032
 * 在临时工作区放一个含 TODO 的文件，faux 编排 read → write 修复 → 总结，
 * 打印工具调用 transcript 与最终文件内容。
 */

import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentLoop } from "../src/agent/agent-loop.ts";
import { NodeExecutionEnv } from "../src/tools/execution-env.ts";
import { createReadTool } from "../src/tools/read-tool.ts";
import { createWriteTool } from "../src/tools/write-tool.ts";
import { createFauxProvider } from "../src/ai/faux.ts";
import {
  assistantTextMessage,
  textOf,
  toolCallBlock,
  userTextMessage,
  type AssistantMessage,
} from "../src/ai/types.ts";

function toolResponse(name: string, args: Record<string, unknown>, id: string): AssistantMessage {
  const message = assistantTextMessage("", "toolUse");
  message.content.push(toolCallBlock(name, args, id));
  return message;
}

async function main(): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "pi-agent-d032-"));
  try {
    const target = join(root, "app.txt");
    await writeFile(target, "TODO: ship the demo\n");

    const env = new NodeExecutionEnv();
    const tools = [createReadTool(env), createWriteTool(env, root)];
    const provider = createFauxProvider([
      toolResponse("read", { path: target }, "c1"),
      toolResponse("write", { path: "app.txt", content: "done: shipped\n", overwrite: true }, "c2"),
      assistantTextMessage("已把 TODO 替换为完成状态。"),
    ]);

    const stream = agentLoop(
      [userTextMessage("修复 app.txt 里的 TODO")],
      { systemPrompt: "system", messages: [] },
      { tools },
      undefined,
      (messages, signal) => provider.complete(messages, { signal }),
    );

    const transcript: string[] = [];
    for await (const event of stream) {
      if (event.type === "tool_execution_start") {
        transcript.push(`call ${event.toolName} ${JSON.stringify(event.args)}`);
      } else if (event.type === "tool_execution_end") {
        transcript.push(`  -> ${event.result.isError ? "error" : "ok"}`);
      }
    }
    await stream.result();

    console.log(transcript.join("\n"));
    console.log("\n修复后文件内容:");
    console.log(await readFile(target, "utf8"));
    const finalMessage = (await stream.result()).at(-1);
    if (finalMessage?.role === "assistant") {
      console.log(`最终回复: ${textOf(finalMessage)}`);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

void main();
