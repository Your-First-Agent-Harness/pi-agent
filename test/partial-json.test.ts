import { describe, expect, it } from "vitest";
import {
  completePartialJson,
  parseStreamingJson,
  repairJson,
} from "../src/ai/partial-json.ts";

describe("repairJson", () => {
  it("escapes raw control characters inside strings", () => {
    const repaired = repairJson('{"a":"line1\nline2\tend"}');
    expect(JSON.parse(repaired)).toEqual({ a: "line1\nline2\tend" });
  });

  it("doubles invalid escape sequences and dangling backslashes", () => {
    expect(JSON.parse(repairJson('{"a":"c:\\x"}'))).toEqual({ a: "c:\\x" });
    // repairJson 只修转义不补结构；悬空反斜杠需 completePartialJson 补引号后才可解析
    const repaired = repairJson('{"a":"end\\');
    expect(repaired).toBe('{"a":"end\\\\');
    expect(JSON.parse(completePartialJson(repaired))).toEqual({ a: "end\\" });
  });

  it("keeps valid JSON untouched", () => {
    const valid = '{"a":1,"b":"x\\n","c":[true,null]}';
    expect(repairJson(valid)).toBe(valid);
  });
});

describe("completePartialJson", () => {
  it.each([
    ["unclosed object", '{"a":1', '{"a":1}'],
    ["unclosed nested object", '{"a":{"b":2', '{"a":{"b":2}}'],
    ["unclosed string value", '{"path":"notes', '{"path":"notes"}'],
    ["dangling key gets null", '{"a"', '{"a":null}'],
    ["colon without value gets null", '{"a":', '{"a":null}'],
    ["trailing comma in object", '{"a":1,', '{"a":1}'],
    ["trailing comma in array", "[1,2,", "[1,2]"],
    ["unclosed array in object", '{"a":[1,2', '{"a":[1,2]}'],
    ["partial literal true", "tru", "true"],
    ["partial literal null", "nu", "null"],
  ])("completes %s", (_name, input, expected) => {
    expect(completePartialJson(input)).toBe(expected);
    expect(() => {
      JSON.parse(completePartialJson(input));
    }).not.toThrow();
  });

  it("leaves already complete JSON parseable unchanged in meaning", () => {
    const complete = '{"a":[1,2],"b":{"c":"d"}}';
    expect(JSON.parse(completePartialJson(complete))).toEqual(JSON.parse(complete));
  });

  it("handles escaped quotes without treating them as string end", () => {
    const completed = completePartialJson('{"a":"say \\"hi"}');
    expect(JSON.parse(completed)).toEqual({ a: 'say "hi' });
  });

  it("completes a raw dangling backslash before closing the string", () => {
    const completed = completePartialJson('{"a":"end\\');
    expect(JSON.parse(completed)).toEqual({ a: "end\\" });
  });
});

describe("parseStreamingJson", () => {
  it("returns empty object for empty or whitespace input", () => {
    expect(parseStreamingJson(undefined)).toEqual({});
    expect(parseStreamingJson("")).toEqual({});
    expect(parseStreamingJson("   ")).toEqual({});
  });

  it("parses complete JSON directly", () => {
    expect(parseStreamingJson('{"path":"a.txt","line":3}')).toEqual({
      path: "a.txt",
      line: 3,
    });
  });

  it("recovers progressively truncated object fragments", () => {
    const full = '{"path":"notes.md","recursive":true,"tags":["a","b"]}';
    const snapshots: Array<Record<string, unknown>> = [];
    for (let cut = 1; cut <= full.length; cut += 3) {
      snapshots.push(parseStreamingJson<Record<string, unknown>>(full.slice(0, cut)));
    }
    const finalSnapshot = snapshots[snapshots.length - 1];
    expect(finalSnapshot).toEqual({
      path: "notes.md",
      recursive: true,
      tags: ["a", "b"],
    });
    // 每个中间快照都必须是对象，供 tool_call_delta 事件安全读取
    for (const snapshot of snapshots) {
      expect(typeof snapshot).toBe("object");
      expect(snapshot).not.toBeNull();
    }
  });

  it("never throws on irrecoverable garbage", () => {
    expect(parseStreamingJson("{,,,")).toEqual({});
    expect(parseStreamingJson('{"a":}')).toEqual({});
  });
});
