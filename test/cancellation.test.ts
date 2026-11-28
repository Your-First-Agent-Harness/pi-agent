import { describe, expect, it } from "vitest";
import { agentLoop } from "../src/agent/agent-loop.ts";
import { isTimeoutReason, withTimeout } from "../src/agent/cancellation.ts";
import type { AgentContext } from "../src/agent/types.ts";
import { createFauxProvider } from "../src/ai/faux.ts";
import {
  assistantTextMessage,
  toolCallBlock,
  userTextMessage,
  type AssistantMessage,
} from "../src/ai/types.ts";

const context: AgentContext = { systemPrompt: "s", messages: [] };

function toolResponse(id: string): AssistantMessage {
  const message = assistantTextMessage("", "toolUse");
  message.content.push(toolCallBlock("echo", {}, id));
  return message;
}

describe("withTimeout", () => {
  it("aborts with TimeoutError after the deadline", async () => {
    const signal = withTimeout(undefined, 10);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(signal.aborted).toBe(true);
    expect(isTimeoutReason(signal.reason)).toBe(true);
  });

  it("preserves an external abort reason when merged", () => {
    const controller = new AbortController();
    const signal = withTimeout(controller.signal, 60_000);
    controller.abort();
    expect(signal.aborted).toBe(true);
    expect(isTimeoutReason(signal.reason)).toBe(false);
  });
});

describe("agentLoop cancellation (D20)", () => {
  it("fails immediately when the signal is already aborted", async () => {
    const provider = createFauxProvider([assistantTextMessage("never")]);
    const controller = new AbortController();
    controller.abort();

    const stream = agentLoop(
      [userTextMessage("x")],
      context,
      {},
      controller.signal,
      (messages, signal) => provider.complete(messages, { signal }),
    );
    await expect(stream.result()).rejects.toMatchObject({ name: "AbortError" });
    expect(provider.calls).toHaveLength(0);
  });

  it("stops between turns and leaves no hanging model calls", async () => {
    const provider = createFauxProvider([
      toolResponse("c1"),
      assistantTextMessage("unreached"),
    ]);
    const controller = new AbortController();
    const stream = agentLoop(
      [userTextMessage("loop")],
      context,
      {
        tools: [
          {
            name: "echo",
            description: "test",
            async execute() {
              // 工具执行期间外部取消，下一轮 turn 边界必须停下
              controller.abort();
              return "ok";
            },
          },
        ],
      },
      controller.signal,
      (messages, signal) => provider.complete(messages, { signal }),
    );
    await expect(stream.result()).rejects.toMatchObject({ name: "AbortError" });
    // 只发生第一轮模型调用，第二轮在 turn 边界被取消
    expect(provider.calls).toHaveLength(1);
  });

  it("fails the loop on timeout with a TimeoutError reason", async () => {
    const provider = createFauxProvider([assistantTextMessage("slow")]);
    // 模拟真实 fetch：信号 abort 时立即以信号原因拒绝
    const slowStream = (
      messages: Parameters<typeof provider.complete>[0],
      signal?: AbortSignal,
    ) =>
      new Promise<Awaited<ReturnType<typeof provider.complete>>>((resolve, reject) => {
        const timer = setTimeout(() => resolve(provider.complete(messages)), 50);
        signal?.addEventListener(
          "abort",
          () => {
            clearTimeout(timer);
            const reason: unknown = signal.reason;
            reject(reason instanceof Error ? reason : new Error("aborted"));
          },
          { once: true },
        );
      });

    const stream = agentLoop(
      [userTextMessage("x")],
      context,
      {},
      withTimeout(undefined, 10),
      slowStream,
    );
    const rejection = await stream.result().then(
      () => new Error("should have rejected"),
      (error: unknown) => error,
    );
    expect(isTimeoutReason(rejection)).toBe(true);
  });
});
