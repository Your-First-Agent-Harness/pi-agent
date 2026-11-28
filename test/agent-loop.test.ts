import { describe, expect, it } from "vitest";
import { agentLoop } from "../src/agent/agent-loop.ts";
import { EventCollector } from "../src/agent/events.ts";
import type { AgentContext } from "../src/agent/types.ts";
import { createFauxProvider } from "../src/ai/faux.ts";
import {
  assistantTextMessage,
  userTextMessage,
} from "../src/ai/types.ts";

const emptyContext: AgentContext = { systemPrompt: "test", messages: [] };

describe("agentLoop single turn (D15)", () => {
  it("emits the documented event sequence for a tool-free prompt", async () => {
    const provider = createFauxProvider([assistantTextMessage("hello back")]);
    const collector = new EventCollector();
    const stream = agentLoop(
      [userTextMessage("hi")],
      emptyContext,
      {},
      undefined,
      (messages, signal) => provider.complete(messages, { signal }),
    );
    for await (const event of stream) {
      void collector.sink(event);
    }

    expect(collector.types()).toEqual([
      "agent_start",
      "turn_start",
      "message_start",
      "message_end",
      "message_start",
      "message_end",
      "turn_end",
      "agent_end",
    ]);
  });

  it("returns prompt plus assistant message as the run result", async () => {
    const provider = createFauxProvider([assistantTextMessage("pong")]);
    const stream = agentLoop(
      [userTextMessage("ping")],
      emptyContext,
      {},
      undefined,
      (messages, signal) => provider.complete(messages, { signal }),
    );

    const result = await stream.result();
    expect(result).toHaveLength(2);
    expect(result[0]?.role).toBe("user");
    expect(result[1]?.role).toBe("assistant");
  });

  it("sends only LLM-visible messages to the model, filtering custom ones", async () => {
    const provider = createFauxProvider([assistantTextMessage("ok")]);
    const context: AgentContext = {
      systemPrompt: "test",
      messages: [
        { role: "custom", kind: "tip", text: "ui only", timestamp: 1 },
      ],
    };
    const stream = agentLoop(
      [userTextMessage("question")],
      context,
      {},
      undefined,
      (messages, signal) => provider.complete(messages, { signal }),
    );
    await stream.result();

    expect(provider.calls[0]).toHaveLength(1);
    expect(provider.calls[0]?.[0]?.role).toBe("user");
  });

  it("fails the stream when the model call throws", async () => {
    const stream = agentLoop(
      [userTextMessage("x")],
      emptyContext,
      {},
      undefined,
      async () => {
        throw new Error("model down");
      },
    );
    await expect(stream.result()).rejects.toThrow("model down");
  });
});
