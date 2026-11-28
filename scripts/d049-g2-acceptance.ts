/**
 * D49 G2 联验脚本（离线 faux，零 token，退出码即验收结论）。
 *
 * 运行：npm run accept:g2
 *
 * 把 G2 已交付的组件串成一条端到端链路：
 *   四工具（read/write/edit/bash）+ ToolRegistry + PhaseMachine + HarnessState
 *   + SessionWriteQueue（JSONL 持久化）+ 输入队列 + before/after 钩子 + Agent Loop
 *
 * 场景：临时会话目录里的缺陷仓库，faux 驱动「测试红 → read 定位 → edit 首次失败
 * → 精确修复 → 测试绿」，中途验证 busy 拒绝、快照隔离、重入写入、steer 入队、
 * 钩子 block。JSONL 杀进程恢复（leaf 回放）留待 D55-D59，本脚本结尾诚实标注。
 */

import { appendFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentLoop } from "../src/agent/agent-loop.ts";
import { EventCollector } from "../src/agent/events.ts";
import type { AgentMessage, AgentTool } from "../src/agent/types.ts";
import { NodeExecutionEnv } from "../src/tools/execution-env.ts";
import { NodeShellEnv, createBashTool } from "../src/tools/bash-tool.ts";
import { createReadTool } from "../src/tools/read-tool.ts";
import { createWriteTool } from "../src/tools/write-tool.ts";
import { createEditTool } from "../src/tools/edit-tool.ts";
import {
  HarnessState,
  InputQueue,
  PhaseMachine,
  SessionWriteQueue,
  ToolRegistry,
  HarnessError,
  type SessionPersister,
} from "../src/harness/index.ts";
import { createFauxProvider } from "../src/ai/faux.ts";
import {
  assistantTextMessage,
  toolCallBlock,
  userTextMessage,
  type AssistantMessage,
} from "../src/ai/types.ts";

const BUGGY_MODULE = `export function add(a, b) {
  return a - b;
}
`;

const TEST_FILE = `import { test } from "node:test";
import assert from "node:assert/strict";
import { add } from "./math.js";

test("add returns the sum", () => {
  assert.equal(add(2, 3), 5);
});
`;

function toolResponse(name: string, args: Record<string, unknown>, id: string): AssistantMessage {
  const message = assistantTextMessage("", "toolUse");
  message.content.push(toolCallBlock(name, args, id));
  return message;
}

function assert(condition: boolean, label: string): void {
  if (!condition) {
    console.error(`  FAIL - ${label}`);
    process.exitCode = 1;
  } else {
    console.log(`  ok - ${label}`);
  }
}

/** 最小 JSONL 持久化后端：append-only，每行一条消息；D55 的会话仓库将替换它。 */
class JsonlPersister implements SessionPersister {
  constructor(private readonly file: string) {}

  async persist(messages: AgentMessage[]): Promise<void> {
    const lines = messages.map((message) => JSON.stringify(message)).join("\n");
    await appendFile(this.file, `${lines}\n`, "utf8");
  }
}

async function main(): Promise<void> {
  console.log("G2 acceptance (D49 联验版): harness + four tools end-to-end (faux, offline)");
  const workspace = await mkdtemp(join(tmpdir(), "pi-agent-g2-"));
  try {
    await writeFile(join(workspace, "math.js"), BUGGY_MODULE);
    await writeFile(join(workspace, "math.test.js"), TEST_FILE);

    // ---- 组件装配 -----------------------------------------------------------
    const env = new NodeExecutionEnv();
    const tools: AgentTool[] = [
      createReadTool(env),
      createWriteTool(env, workspace),
      createEditTool(env, workspace),
      createBashTool(new NodeShellEnv()),
    ];
    const registry = new ToolRegistry({ tools });
    const machine = new PhaseMachine();
    const state = new HarnessState({
      sessionId: "g2-session",
      config: {
        modelRef: "faux/faux-1",
        systemPrompt: "base",
        activeToolNames: registry.activeToolNames,
        maxTurns: 10,
        maxToolErrors: 3,
      },
    });
    const sessionFile = join(workspace, "session.jsonl");
    const writeQueue = new SessionWriteQueue(new JsonlPersister(sessionFile));
    const steerQueue = new InputQueue("one-at-a-time");
    const hookCalls: string[] = [];

    // ---- 1. 主链路：红 → 定位 → 失败重试 → 修复 → 绿 ------------------------
    const testCommand = `cd '${workspace}' && node --test`;
    const provider = createFauxProvider([
      toolResponse("bash", { command: testCommand }, "c1"),
      toolResponse("read", { path: join(workspace, "math.js") }, "c2"),
      toolResponse("edit", { path: "math.js", oldString: "return a + b;", newString: "return a + b;" }, "c3"),
      toolResponse("edit", { path: "math.js", oldString: "return a - b;", newString: "return a + b;" }, "c4"),
      toolResponse("bash", { command: testCommand }, "c5"),
      assistantTextMessage("缺陷已修复，测试全绿。"),
    ]);

    const collector = new EventCollector();
    const snapshotBefore = state.createTurnState();
    const busyRejected = machine.run("turn", async () => {
      // 忙时结构操作拒绝
      try {
        machine.begin("compaction");
        return "no-throw";
      } catch (error) {
        return error instanceof HarnessError && error.code === "busy" ? "busy" : "other";
      }
    });
    assert((await busyRejected) === "busy", "phase machine rejects structural operation while busy");
    assert(machine.isIdle, "phase returns to idle after run settles");

    const mainRun = machine.run("turn", async () => {
      state.updateConfig({ systemPrompt: "changed mid-flight" });
      const stream = agentLoop(
        [userTextMessage("math.js 的测试挂了，定位并修复")],
        { systemPrompt: snapshotBefore.systemPrompt, messages: [] },
        {
          tools: registry.getActiveTools(),
          beforeToolCall: async (input) => {
            hookCalls.push(`before:${input.toolName}`);
            // .env 保护策略：钩子层直接 block，不触碰 execute
            if (input.toolName === "write" && String(input.args.path).includes(".env")) {
              return { block: true, reason: "policy: .env is protected" };
            }
            return undefined;
          },
          afterToolCall: async (input) => {
            hookCalls.push(`after:${input.toolName}`);
            // 重入：工具执行中往会话写队列与 steer 队列各放一条
            writeQueue.enqueue(userTextMessage(`note:${input.toolName} completed`));
            steerQueue.enqueue(userTextMessage(`steer:${input.toolName}`));
            return undefined;
          },
        },
        undefined,
        (messages, signal) => provider.complete(messages, { signal }),
      );
      for await (const event of stream) {
        void collector.sink(event);
      }
      return stream.result();
    });
    const result = await mainRun;

    assert(machine.isIdle, "phase resets to idle in finally after main run");
    assert(snapshotBefore.systemPrompt === "base", "turn snapshot immune to mid-flight config change");
    assert(state.config.systemPrompt === "changed mid-flight", "live config getter returns latest value");
    const toolResults = result.filter((message) => message.role === "toolResult");
    assert(toolResults.length === 5, "five tool results in transcript");
    assert(toolResults[2]?.isError === true, "first edit attempt failed and was fed back as isError");
    assert(toolResults[3]?.isError === false, "second edit succeeded");
    const greenResult = toolResults[4];
    assert(
      greenResult?.role === "toolResult" && greenResult.content[0]?.type === "text" &&
        greenResult.content[0].text.includes("exit code: 0"),
      "final test run is green (exit code 0)",
    );

    // ---- 2. save point：重入写入按序落 JSONL --------------------------------
    await writeQueue.savePoint([assistantTextMessage("turn summary")]);
    const raw = await readFile(sessionFile, "utf8");
    const lines = raw.trim().split("\n").filter(Boolean);
    const roles = lines.map((line) => (JSON.parse(line) as AgentMessage).role);
    assert(roles[0] === "assistant", "save point persists agent message before queued writes");
    assert(roles.slice(1).every((role) => role === "user"), "reentrant queued writes follow in order");
    assert(lines.length === 6, "one agent message + five reentrant notes persisted");

    // ---- 3. steer 队列：安全点逐条排空 --------------------------------------
    const firstSteer = steerQueue.drain();
    const secondSteer = steerQueue.drain();
    assert(firstSteer.length === 1 && secondSteer.length === 1, "one-at-a-time steer drain at safe points");
    steerQueue.setMode("all");
    assert(steerQueue.drain().length === 3, "remaining steers drain together in all mode");

    // ---- 4. 钩子 block：.env 写入不触达磁盘 --------------------------------
    const blockProvider = createFauxProvider([
      toolResponse("write", { path: ".env", content: "SECRET=x" }, "b1"),
      assistantTextMessage("blocked"),
    ]);
    const blocked = await machine.run("turn", () =>
      agentLoop(
        [userTextMessage("写 .env")],
        { systemPrompt: "s", messages: [] },
        {
          tools: registry.getActiveTools(),
          beforeToolCall: async (input) => {
            hookCalls.push(`before:${input.toolName}`);
            return input.toolName === "write" && String(input.args.path).includes(".env")
              ? { block: true, reason: "policy: .env is protected" }
              : undefined;
          },
        },
        undefined,
        (messages, signal) => blockProvider.complete(messages, { signal }),
      ).result(),
    );
    const blockedResult = blocked.find((message) => message.role === "toolResult");
    assert(
      blockedResult?.role === "toolResult" && blockedResult.isError &&
        blockedResult.content[0]?.type === "text" &&
        blockedResult.content[0].text.includes("policy: .env is protected"),
      "beforeToolCall block produces policy error without executing",
    );

    // ---- 5. ToolRegistry：白名单校验与持久化条目 ----------------------------
    const registry2 = new ToolRegistry({ tools });
    try {
      registry2.setActiveTools(["ghost"]);
      assert(false, "unknown tool name must be rejected");
    } catch (error) {
      assert(error instanceof HarnessError && error.code === "invalid_argument", "unknown active tool rejected with typed error");
    }
    registry2.setActiveTools(["read", "edit"]);
    assert(
      registry2.changes[0]?.type === "active_tools_change" &&
        registry2.changes[0]?.activeToolNames.join(",") === "read,edit",
      "active tool change produces a durable entry",
    );
    assert(hookCalls.filter((entry) => entry.startsWith("before:")).length === 6, "before hook fired for every tool call");
    assert(hookCalls.filter((entry) => entry.startsWith("after:")).length === 5, "after hook skipped blocked call");

    console.log("\nG2 覆盖矩阵：");
    console.log("  [x] 四工具经 ExecutionEnv/ShellEnv，路径保护与退出码归一");
    console.log("  [x] phase 状态机 busy 拒绝 + finally 复位");
    console.log("  [x] turn 快照隔离、活配置最新值");
    console.log("  [x] save point + JSONL 落盘顺序、重入写入不丢");
    console.log("  [x] steering 队列 one-at-a-time/all");
    console.log("  [x] before/afterToolCall 钩子 block 与归一化");
    console.log("  [x] ToolRegistry 白名单校验与 active_tools_change 条目");
    console.log("  [ ] 杀进程后从最后 leaf 恢复（D55-D59 JSONL 会话树交付后补验）");
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }

  if (process.exitCode === 1) {
    console.error("G2 acceptance FAILED");
  } else {
    console.log("G2 acceptance PASSED (D49 联验版)");
  }
}

void main();
