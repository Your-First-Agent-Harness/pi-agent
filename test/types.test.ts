import { describe, expect, it } from "vitest";
import {
  assistantTextMessage,
  extractToolCalls,
  imageBlock,
  isAssistantMessage,
  isToolResultMessage,
  isUserMessage,
  textBlock,
  textOf,
  thinkingBlock,
  toolCallBlock,
  toolResultMessage,
  userTextMessage,
} from "../src/ai/types.ts";

describe("content block constructors", () => {
  it("builds typed blocks with PI-compatible discriminators", () => {
    expect(textBlock("hi")).toEqual({ type: "text", text: "hi" });
    expect(thinkingBlock("reasoning")).toEqual({ type: "thinking", thinking: "reasoning" });
    expect(imageBlock("abcd", "image/png")).toEqual({
      type: "image",
      data: "abcd",
      mimeType: "image/png",
    });
    expect(toolCallBlock("read", { path: "a.txt" }, "call-1")).toEqual({
      type: "toolCall",
      id: "call-1",
      name: "read",
      arguments: { path: "a.txt" },
    });
  });

  it("generates unique tool call ids when omitted", () => {
    const first = toolCallBlock("a", {});
    const second = toolCallBlock("b", {});
    expect(first.id).not.toBe(second.id);
  });
});

describe("message constructors and guards", () => {
  it("builds the three LLM message roles", () => {
    const user = userTextMessage("hello", 1);
    const assistant = assistantTextMessage("world", "stop", 2);
    const toolResult = toolResultMessage("call-1", "read", "file contents", false, 3);

    expect(user.role).toBe("user");
    expect(assistant.role).toBe("assistant");
    expect(toolResult.role).toBe("toolResult");
    expect(toolResult.isError).toBe(false);

    expect(isUserMessage(user)).toBe(true);
    expect(isAssistantMessage(assistant)).toBe(true);
    expect(isToolResultMessage(toolResult)).toBe(true);
    expect(isUserMessage(toolResult)).toBe(false);
  });
});

describe("extractToolCalls", () => {
  it("returns only tool call blocks in order", () => {
    const assistant = assistantTextMessage("let me check");
    assistant.content.push(toolCallBlock("read", { path: "a.txt" }, "c1"));
    assistant.content.push(thinkingBlock("thinking"));
    assistant.content.push(toolCallBlock("bash", { command: "ls" }, "c2"));

    const calls = extractToolCalls(assistant);
    expect(calls.map((call) => call.id)).toEqual(["c1", "c2"]);
    expect(calls.map((call) => call.name)).toEqual(["read", "bash"]);
  });
});

describe("textOf", () => {
  it("joins text blocks and ignores thinking content", () => {
    const assistant = assistantTextMessage("first");
    assistant.content.push(thinkingBlock("hidden"));
    assistant.content.push(textBlock(" second"));

    expect(textOf(assistant)).toBe("first second");
  });

  it("reads tool result text", () => {
    const result = toolResultMessage("c1", "read", "file body");
    expect(textOf(result)).toBe("file body");
  });
});
