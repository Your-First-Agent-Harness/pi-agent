import { describe, expect, it } from "vitest";
import { agentLoop } from "../src/agent/agent-loop.ts";
import type { AgentContext, AgentTool } from "../src/agent/types.ts";
import { createFauxProvider } from "../src/ai/faux.ts";
import {
  assistantTextMessage,
  toolCallBlock,
  userTextMessage,
  type AssistantMessage,
} from "../src/ai/types.ts";

const context: AgentContext = { systemPrompt: "s", messages: [] };

function toolResponse(name: string, id: string): AssistantMessage {
  const message = assistantTextMessage("", "toolUse");
  message.content.push(toolCallBlock(name, {}, id));
  return message;
}

const streamOf = (provider: ReturnType<typeof createFauxProvider>) =>
  (messages: Parameters<typeof provider.complete>[0], signal?: AbortSignal) =>
    provider.complete(messages, { signal });

describe("consecutive tool error limit (D22)", () => {
  it("terminates after the configured number of consecutive error batches", async () => {
    const provider = createFauxProvider([
      toolResponse("missing", "c1"),
      toolResponse("missing", "c2"),
    ]);

    const stream = agentLoop(
      [userTextMessage("go")],
      context,
      { tools: [], maxToolErrors: 2, maxTurns: 5 },
      undefined,
      streamOf(provider),
    );
    await expect(stream.result()).rejects.toThrow(/tool error limit \(2\)/);
    expect(provider.calls).toHaveLength(2);
  });

  it("resets the error streak once a tool succeeds so self-repair works", async () => {
    let calls = 0;
    const flaky: AgentTool = {
      name: "flaky",
      description: "fails once then works",
      async execute() {
        calls += 1;
        if (calls === 1) {
          throw new Error("transient");
        }
        return "recovered";
      },
    };
    const provider = createFauxProvider([
      toolResponse("flaky", "c1"),
      toolResponse("flaky", "c2"),
      assistantTextMessage("all good"),
    ]);

    const stream = agentLoop(
      [userTextMessage("go")],
      context,
      { tools: [flaky], maxToolErrors: 2 },
      undefined,
      streamOf(provider),
    );
    const result = await stream.result();

    expect(calls).toBe(2);
    expect(result[result.length - 1]?.role).toBe("assistant");
  });

  it("keeps running below the default limit while errors are interleaved with success", async () => {
    const ok: AgentTool = {
      name: "ok",
      description: "always ok",
      async execute() {
        return "fine";
      },
    };
    const provider = createFauxProvider([
      toolResponse("missing", "c1"),
      toolResponse("ok", "c2"),
      assistantTextMessage("done"),
    ]);

    const stream = agentLoop(
      [userTextMessage("go")],
      context,
      { tools: [ok] },
      undefined,
      streamOf(provider),
    );
    const result = await stream.result();
    expect(result).toHaveLength(6);
  });
});
