import { describe, expect, it } from "vitest";
import { convertToLlm } from "../src/agent/convert.ts";
import {
  assistantTextMessage,
  toolResultMessage,
  userTextMessage,
} from "../src/ai/types.ts";
import type { AgentMessage } from "../src/agent/types.ts";

describe("convertToLlm", () => {
  it("passes the three LLM roles through unchanged", () => {
    const messages: AgentMessage[] = [
      userTextMessage("hi", 1),
      assistantTextMessage("hello", "stop", 2),
      toolResultMessage("c1", "read", "body", false, 3),
    ];

    const llmMessages = convertToLlm(messages);
    expect(llmMessages).toHaveLength(3);
    expect(llmMessages.map((message) => message.role)).toEqual([
      "user",
      "assistant",
      "toolResult",
    ]);
  });

  it("filters custom UI-only messages at the LLM boundary", () => {
    const messages: AgentMessage[] = [
      userTextMessage("question", 1),
      { role: "custom", kind: "notification", text: "background event", timestamp: 2 },
      assistantTextMessage("answer", "stop", 3),
      { role: "custom", kind: "tip", text: "another ui event", timestamp: 4 },
    ];

    const llmMessages = convertToLlm(messages);
    expect(llmMessages).toHaveLength(2);
    expect(llmMessages.map((message) => message.role)).toEqual(["user", "assistant"]);
  });

  it("returns a new array and never mutates the input", () => {
    const input: AgentMessage[] = [
      { role: "custom", kind: "n", text: "x", timestamp: 1 },
      userTextMessage("y", 2),
    ];
    const result = convertToLlm(input);
    result.pop();

    expect(input).toHaveLength(2);
    expect(input[0]?.role).toBe("custom");
  });

  it("returns an empty array when the context holds only custom messages", () => {
    expect(
      convertToLlm([
        { role: "custom", kind: "n", text: "x", timestamp: 1 },
        { role: "custom", kind: "n2", text: "y", timestamp: 2 },
      ]),
    ).toEqual([]);
  });
});
