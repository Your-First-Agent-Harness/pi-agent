/**
 * D25 G1 关卡验收脚本（离线 faux，零 token，退出码即验收结论）。
 *
 * 运行：npm run accept:g1
 * 通过标准（对应 docs/gates.md G1）：
 * 1. faux 驱动「读文件 → 工具回填 → 模型总结」完整两轮链路
 * 2. 事件序列包含 tool_execution_start/end 且顺序正确
 * 3. 最终消息为 assistant 文本，工具结果按源顺序回填
 * 4. 失败路径矩阵行为：未知工具产生 isError 结果且循环可恢复
 */

import { agentLoop } from "../src/agent/agent-loop.ts";
import { EventCollector } from "../src/agent/events.ts";
import type { AgentTool } from "../src/agent/types.ts";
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

function assert(condition: boolean, label: string): void {
  if (!condition) {
    console.error(`G1 acceptance FAILED: ${label}`);
    process.exitCode = 1;
  } else {
    console.log(`  ok - ${label}`);
  }
}

async function main(): Promise<void> {
  console.log("G1 acceptance: agent loop end-to-end (faux, offline)");

  const readTool: AgentTool = {
    name: "read",
    description: "read a text file",
    parameters: {
      type: "object",
      properties: { path: { type: "string" } },
      required: ["path"],
    },
    async execute(args) {
      return `contents of ${String(args.path)}:\n- ship G1`;
    },
  };

  const provider = createFauxProvider([
    toolResponse("read", { path: "notes.md" }, "call-1"),
    assistantTextMessage("notes.md 的待办是 ship G1。"),
  ]);

  const collector = new EventCollector();
  const stream = agentLoop(
    [userTextMessage("读一下 notes.md 并总结")],
    { systemPrompt: "system", messages: [] },
    { tools: [readTool] },
    undefined,
    (messages, signal) => provider.complete(messages, { signal }),
  );
  for await (const event of stream) {
    void collector.sink(event);
  }
  const result = await stream.result();

  const types = collector.types();
  assert(provider.calls.length === 2, "model called exactly twice (two turns)");
  assert(types.includes("tool_execution_start"), "tool execution started");
  assert(types.includes("tool_execution_end"), "tool execution ended");
  assert(
    types.indexOf("tool_execution_start") < types.indexOf("tool_execution_end"),
    "start event precedes end event",
  );
  const toolResults = result.filter((message) => message.role === "toolResult");
  assert(toolResults.length === 1 && toolResults[0]?.isError === false, "one successful tool result");
  const finalMessage = result[result.length - 1];
  assert(
    finalMessage?.role === "assistant" && textOf(finalMessage).includes("ship G1"),
    "final assistant summary present",
  );

  // 失败路径：未知工具可恢复
  const recovery = createFauxProvider([
    toolResponse("ghost", {}, "call-x"),
    assistantTextMessage("recovered"),
  ]);
  const recoveryResult = await agentLoop(
    [userTextMessage("go")],
    { systemPrompt: "system", messages: [] },
    { tools: [] },
    undefined,
    (messages, signal) => recovery.complete(messages, { signal }),
  ).result();
  const errorResult = recoveryResult.find((message) => message.role === "toolResult");
  assert(
    errorResult?.role === "toolResult" && errorResult.isError,
    "unknown tool becomes isError result and loop recovers",
  );

  if (process.exitCode === 1) {
    console.error("G1 acceptance FAILED");
  } else {
    console.log("G1 acceptance PASSED");
  }
}

void main();
