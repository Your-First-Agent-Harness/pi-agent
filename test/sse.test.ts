import { describe, expect, it } from "vitest";
import { SSE_DONE, SseParser, isDoneSentinel, type SseEvent } from "../src/ai/sse.ts";

function parseWhole(document: string): SseEvent[] {
  const parser = new SseParser();
  const events = parser.push(document);
  return events.concat(parser.flush());
}

describe("SseParser", () => {
  it("parses a single data event dispatched by a blank line", () => {
    expect(parseWhole('data: {"a":1}\n\n')).toEqual([{ data: '{"a":1}' }]);
  });

  it("joins multiple data lines with a newline and keeps event/id fields", () => {
    const document = "event: update\nid: 42\ndata: line one\ndata: line two\n\n";
    expect(parseWhole(document)).toEqual([
      { event: "update", id: "42", data: "line one\nline two" },
    ]);
  });

  it("ignores comment/heartbeat lines and CRLF endings", () => {
    const document = ": heartbeat\r\ndata: hello\r\n\r\n";
    expect(parseWhole(document)).toEqual([{ data: "hello" }]);
  });

  it("treats a missing colon as an empty value and tolerates no space after colon", () => {
    expect(parseWhole("data:no-space\n\n")).toEqual([{ data: "no-space" }]);
    expect(parseWhole("data\n\n")).toEqual([{ data: "" }]);
  });

  it("flushes a trailing event that has no terminating blank line", () => {
    const parser = new SseParser();
    expect(parser.push("data: trailing\n")).toEqual([]);
    expect(parser.flush()).toEqual([{ data: "trailing" }]);
  });

  it("resets event type after each dispatch", () => {
    const document = "event: patch\ndata: first\n\ndata: second\n\n";
    expect(parseWhole(document)).toEqual([
      { event: "patch", data: "first" },
      { data: "second" },
    ]);
  });

  it("produces identical events for every possible fragmentation of the document", () => {
    const document = [
      ": keep-alive",
      "event: delta",
      "id: 7",
      "data: {\"chunk\":\"abc\"}",
      "",
      "data: line 1",
      "data: line 2",
      "",
      `data: ${SSE_DONE}`,
      "",
    ].join("\n");
    const baseline = parseWhole(document);

    for (let cut = 1; cut < document.length; cut += 1) {
      const parser = new SseParser();
      const rebuilt = parser
        .push(document.slice(0, cut))
        .concat(parser.push(document.slice(cut)))
        .concat(parser.flush());
      expect(rebuilt).toEqual(baseline);
    }
  });
});

describe("isDoneSentinel", () => {
  it("matches the trimmed [DONE] marker and nothing else", () => {
    expect(isDoneSentinel(SSE_DONE)).toBe(true);
    expect(isDoneSentinel("  [DONE]  ")).toBe(true);
    expect(isDoneSentinel('{"done":true}')).toBe(false);
  });
});
