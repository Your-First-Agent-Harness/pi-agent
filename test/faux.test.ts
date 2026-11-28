import { describe, expect, it } from "vitest";
import { FauxProvider, createFauxProvider } from "../src/ai/faux.ts";
import {
  assistantTextMessage,
  toolCallBlock,
  userTextMessage,
  type AssistantMessage,
  type Message,
} from "../src/ai/types.ts";

describe("FauxProvider", () => {
  it("rejects an empty script up front", () => {
    expect(() => new FauxProvider({ responses: [] })).toThrow(/at least one/);
  });

  it("returns scripted responses in order without network access", async () => {
    const provider = createFauxProvider([
      assistantTextMessage("first"),
      assistantTextMessage("second"),
    ]);

    expect(provider.name).toBe("faux");
    await expect(provider.complete([])).resolves.toMatchObject({
      role: "assistant",
      stopReason: "stop",
    });
    const second = await provider.complete([]);
    expect(second.content).toEqual([{ type: "text", text: "second" }]);
  });

  it("throws when the script is exhausted", async () => {
    const provider = createFauxProvider([assistantTextMessage("only")]);
    await provider.complete([]);
    await expect(provider.complete([])).rejects.toThrow(/script exhausted/);
  });

  it("records snapshots of every input message batch", async () => {
    const provider = createFauxProvider([assistantTextMessage("ok")]);
    const input: Message[] = [userTextMessage("hello")];

    await provider.complete(input);
    input.push(userTextMessage("mutated after call"));

    expect(provider.calls).toHaveLength(1);
    expect(provider.calls[0]).toHaveLength(1);
  });

  it("supports function responses that inspect the incoming messages", async () => {
    const dynamic = createFauxProvider([
      (messages: Message[]): AssistantMessage =>
        assistantTextMessage(`seen ${messages.length} message(s)`),
    ]);

    const response = await dynamic.complete([userTextMessage("a"), userTextMessage("b")]);
    expect(response.content).toEqual([{ type: "text", text: "seen 2 message(s)" }]);
  });

  it("aborts before recording the call when the signal is already aborted", async () => {
    const provider = createFauxProvider([assistantTextMessage("never")]);
    const controller = new AbortController();
    controller.abort();

    await expect(provider.complete([], { signal: controller.signal })).rejects.toMatchObject({
      name: "AbortError",
    });
    expect(provider.calls).toHaveLength(0);
  });

  it("can script tool-call responses for later agent loop tests", async () => {
    const message = assistantTextMessage("", "toolUse");
    message.content.push(toolCallBlock("read", { path: "notes.md" }, "call-9"));
    const provider = createFauxProvider([message]);

    const response = await provider.complete([]);
    expect(response.stopReason).toBe("toolUse");
    expect(response.content[1]).toMatchObject({ type: "toolCall", name: "read" });
  });
});
