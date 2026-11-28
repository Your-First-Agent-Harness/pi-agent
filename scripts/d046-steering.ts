/**
 * D46 Demo：运行中插话（steering / follow-up），离线 faux，零 token。
 *
 * 运行：npm run demo:d046
 *
 * 演示三条语义：
 * 1. idle 状态插话被 PhaseMachine 拒绝（invalid_state）
 * 2. 工具执行期间（harness 事件栈上）入队三条 steer，turn 边界作为安全点排空：
 *    - one-at-a-time：每个安全点只放行一条
 *    - all：一次排空
 * 3. follow-up 在 run 结束后仍保留，等待下一次用户发起的 turn
 *
 * 脚本结尾自检关键证据，缺失则非零退出。
 */

import { agentLoop } from "../src/agent/agent-loop.ts";
import type { AgentTool } from "../src/agent/types.ts";
import { HarnessError, InputQueue, PhaseMachine } from "../src/harness/index.ts";
import { createFauxProvider } from "../src/ai/faux.ts";
import {
  assistantTextMessage,
  toolCallBlock,
  userTextMessage,
  type AssistantMessage,
} from "../src/ai/types.ts";

function toolResponse(name: string, id: string): AssistantMessage {
  const message = assistantTextMessage("", "toolUse");
  message.content.push(toolCallBlock(name, {}, id));
  return message;
}

function texts(messages: ReturnType<InputQueue["peek"]>): string[] {
  return messages.map((message) =>
    message.content.map((block) => (block.type === "text" ? block.text : "")).join(""),
  );
}

async function main(): Promise<void> {
  const evidence = { idleRejected: false, midFlightEnqueue: false, oneAtATime: false, allMode: false };
  const machine = new PhaseMachine();
  const steerQueue = new InputQueue("one-at-a-time");
  const followUpQueue = new InputQueue("all");

  // 1. idle 拒绝
  try {
    machine.assertBusy("steer");
    steerQueue.enqueue(userTextMessage("too early"));
  } catch (error) {
    if (error instanceof HarnessError && error.code === "invalid_state") {
      evidence.idleRejected = true;
      console.log(`✓ idle 插话被拒绝: ${error.message}`);
    }
  }

  await machine.run("turn", async () => {
    // 工具执行期间从事件栈内部发起插话 —— 重入安全
    const longJob: AgentTool = {
      name: "long-job",
      description: "simulated long-running job",
      async execute() {
        steerQueue.enqueue(userTextMessage("steer A: 先跑测试"));
        steerQueue.enqueue(userTextMessage("steer B: 别动 main 分支"));
        steerQueue.enqueue(userTextMessage("steer C: 日志改成 JSON"));
        followUpQueue.enqueue(userTextMessage("follow-up: 明天补文档"));
        return "job done";
      },
    };

    const provider = createFauxProvider([
      toolResponse("long-job", "c1"),
      assistantTextMessage("收到，任务完成。"),
    ]);
    const stream = agentLoop(
      [userTextMessage("启动长任务")],
      { systemPrompt: "s", messages: [] },
      { tools: [longJob] },
      undefined,
      (messages, signal) => provider.complete(messages, { signal }),
    );
    for await (const event of stream) {
      if (event.type === "tool_execution_end") {
        console.log(`工具结束时排队中的 steer: ${texts(steerQueue.peek()).join(" | ")}`);
        evidence.midFlightEnqueue = steerQueue.size === 3;
      }
    }
    await stream.result();

    // 2. turn 边界 = 安全点；one-at-a-time 每次只放行一条
    const first = texts(steerQueue.drain());
    const second = texts(steerQueue.drain());
    console.log(`安全点 1 注入: ${first.join(" / ")}`);
    console.log(`安全点 2 注入: ${second.join(" / ")}`);
    evidence.oneAtATime = first[0] === "steer A: 先跑测试" && second[0] === "steer B: 别动 main 分支";

    // 切 all 模式，剩余一次排空
    steerQueue.setMode("all");
    const rest = texts(steerQueue.drain());
    console.log(`切 all 后一次排空: ${rest.join(" / ")}`);
    evidence.allMode = rest.length === 1 && rest[0] === "steer C: 日志改成 JSON";
  });

  // 3. run 结束后 follow-up 仍保留
  console.log(`run 结束后 follow-up 队列: ${texts(followUpQueue.peek()).join(" / ")}`);
  const followUps = texts(followUpQueue.drain());
  console.log(`下次用户 turn 前一次性消费: ${followUps.join(" / ")}`);

  const checks = [
    ["idle 插话被拒绝", evidence.idleRejected],
    ["工具执行中入队 3 条 steer", evidence.midFlightEnqueue],
    ["one-at-a-time 每安全点一条", evidence.oneAtATime],
    ["all 模式一次排空", evidence.allMode],
    ["follow-up 跨 run 保留", followUps.length === 1],
  ];
  for (const [label, ok] of checks) {
    console.log(`${ok ? "✓" : "✗"} ${label}`);
  }
  if (checks.some(([, ok]) => !ok)) {
    process.exitCode = 1;
  }
}

void main();
