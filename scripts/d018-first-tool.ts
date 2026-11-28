/**
 * D18 Demo：Agent 第一次自主调用工具（离线 faux，零 token）。
 *
 * 运行：npm run demo:d018
 * 脚本用 faux 脚本编排「先请求 read 工具 → 收到 toolResult → 总结」两轮循环，
 * 逐条打印生命周期事件，让 turn 边界与工具回填过程可见。
 */

import { agentLoop } from "../src/agent/agent-loop.ts";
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

async function main(): Promise<void> {
  const readTool: AgentTool = {
    name: "read",
    description: "read a text file",
    async execute(args) {
      const path = typeof args.path === "string" ? args.path : "unknown";
      return `contents of ${path}:\n# notes\n- ship the demo\n- write docs`;
    },
  };

  const provider = createFauxProvider([
    toolResponse("read", { path: "notes.md" }, "call-1"),
    assistantTextMessage("notes.md 里有两件事：发布 demo 和写文档。"),
  ]);

  const stream = agentLoop(
    [userTextMessage("读一下 notes.md 并总结")],
    { systemPrompt: "You are a concise coding assistant.", messages: [] },
    { tools: [readTool] },
    undefined,
    (messages, signal) => provider.complete(messages, { signal }),
  );

  const timeline: string[] = [];
  for await (const event of stream) {
    switch (event.type) {
      case "tool_execution_start":
        timeline.push(`  -> ${event.type} ${event.toolName}(${JSON.stringify(event.args)})`);
        break;
      case "tool_execution_end":
        timeline.push(`  <- ${event.type} isError=${event.result.isError}`);
        break;
      case "message_end":
        if (event.message.role === "assistant") {
          timeline.push(`  .. assistant: ${textOf(event.message) || "(tool call)"}`);
        }
        break;
      default:
        timeline.push(`== ${event.type}`);
    }
  }

  const result = await stream.result();
  console.log(timeline.join("\n"));
  console.log(`\n模型调用轮次: ${provider.calls.length}`);
  console.log(`新增消息数: ${result.length}`);
  const finalMessage = result[result.length - 1];
  if (finalMessage?.role === "assistant") {
    console.log(`最终回复: ${textOf(finalMessage)}`);
  }
}

void main();
