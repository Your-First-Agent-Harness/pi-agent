import { describe, expect, it } from "vitest";
import {
  omissionMarker,
  sliceUtf8,
  spillIfNeeded,
  truncateHeadLines,
  truncateMiddle,
  truncateTailLines,
  utf8ByteLength,
  type SpillWriter,
} from "../src/tools/truncate.ts";
import { err, fsError, ok, type Result } from "../src/tools/result.ts";
import type { FsError } from "../src/tools/result.ts";

describe("UTF-8 safe primitives (D65)", () => {
  it("counts bytes rather than UTF-16 code units", () => {
    expect("中文".length).toBe(2);
    expect(utf8ByteLength("中文")).toBe(6);
    expect(utf8ByteLength("a中")).toBe(4);
    // emoji 是代理对：JS 长度 2，UTF-8 4 字节
    expect("😀".length).toBe(2);
    expect(utf8ByteLength("😀")).toBe(4);
  });

  it("never slices through a multibyte character", () => {
    // 每个汉字 3 字节：中(0-2) 文(3-5) 测(6-8) 试(9-11)
    // 终点 5 把「文」切剩 2 字节：整个字符丢弃，只留完整的「中」
    expect(sliceUtf8("中文测试", 0, 5)).toBe("中");
    // 起点 1 落在「中」内部 → 前进到 3；终点 4 又切坏「文」→ 丢弃，结果空串
    expect(sliceUtf8("中文测试", 1, 4)).toBe("");
    // 终点 3 恰好排除三字节的「中」，ASCII 部分完整保留
    expect(sliceUtf8("a中b", 0, 3)).toBe("a");
    // 4 字节 emoji 中间下刀：保留完整 emoji 或不保留，不能切出半个
    const sliced = sliceUtf8("x😀y", 0, 3);
    expect(sliced).toBe("x");
    expect(sliced.includes("�")).toBe(false);
  });

  it("tail slices starting inside a character advance to the next boundary", () => {
    // 干净边界：从「文」的 lead byte 开始，三个完整汉字
    expect(sliceUtf8("中文测试", 3, 12)).toBe("文测试");
    // 起点 4/5 都落在「文」内部：前进到「测」的边界，「文」整体舍弃
    expect(sliceUtf8("中文测试", 4, 12)).toBe("测试");
    expect(sliceUtf8("中文测试", 5, 12)).toBe("测试");
  });
});

describe("truncateMiddle layered truncation (D65)", () => {
  it("returns content untouched within budget", () => {
    const text = "short output";
    const outcome = truncateMiddle(text, { maxBytes: 100 });
    expect(outcome.truncated).toBe(false);
    expect(outcome.content).toBe(text);
    expect(outcome.omittedBytes).toBe(0);
    expect(outcome.outputBytes).toBe(utf8ByteLength(text));
  });

  it("keeps head and tail around an explicit marker and stays within budget", () => {
    const text = "x".repeat(1000);
    const outcome = truncateMiddle(text, { maxBytes: 100 });
    expect(outcome.truncated).toBe(true);
    expect(outcome.outputBytes).toBeLessThanOrEqual(100);
    expect(outcome.content).toContain("bytes truncated");
    expect(outcome.content.startsWith("x")).toBe(true);
    expect(outcome.content.endsWith("x")).toBe(true);
    // 省略量对账：总量 = 头 + 省略 + 尾
    const marker = omissionMarker(outcome.omittedBytes);
    const keptBytes = outcome.outputBytes - utf8ByteLength(marker);
    expect(keptBytes + outcome.omittedBytes).toBe(1000);
  });

  it("keeps multibyte output valid Unicode after truncation", () => {
    const text = `开头${"汉".repeat(200)}结尾`;
    const outcome = truncateMiddle(text, { maxBytes: 60 });
    expect(outcome.outputBytes).toBeLessThanOrEqual(60);
    // 重新编码必须得到同样的字节，且无替换符——证明没有切坏字符
    expect(utf8ByteLength(outcome.content)).toBe(outcome.outputBytes);
    expect(outcome.content.includes("�")).toBe(false);
    expect(outcome.content).toContain("开头");
    expect(outcome.content).toContain("结尾");
  });

  it("respects explicit head/tail byte budgets", () => {
    const text = `${"h".repeat(100)}${"m".repeat(100)}${"t".repeat(100)}`;
    const outcome = truncateMiddle(text, { maxBytes: 120, headBytes: 40, tailBytes: 40 });
    expect(outcome.content.startsWith("h".repeat(40))).toBe(true);
    expect(outcome.content.endsWith("t".repeat(40))).toBe(true);
    expect(outcome.content).not.toContain("h".repeat(41));
  });

  it("rejects non-positive budgets", () => {
    expect(() => truncateMiddle("abc", { maxBytes: 0 })).toThrow(/maxBytes/);
  });
});

describe("line-level truncation (D65)", () => {
  const lines = Array.from({ length: 10 }, (_, i) => `line-${i}`).join("\n");

  it("head truncation keeps only complete leading lines with a marker", () => {
    const outcome = truncateHeadLines(lines, 3);
    expect(outcome.truncated).toBe(true);
    expect(outcome.outputLines).toBe(3);
    expect(outcome.content.startsWith("line-0\nline-1\nline-2")).toBe(true);
    expect(outcome.content).toContain("7 of 10 lines truncated");
    expect(outcome.content.includes("line-3")).toBe(false);
  });

  it("tail truncation keeps only complete trailing lines with a marker", () => {
    const outcome = truncateTailLines(lines, 2);
    expect(outcome.truncated).toBe(true);
    expect(outcome.outputLines).toBe(2);
    expect(outcome.content.endsWith("line-8\nline-9")).toBe(true);
    expect(outcome.content).toContain("8 of 10 lines truncated");
    expect(outcome.content.includes("line-0")).toBe(false);
  });

  it("is a no-op when the line limit is not reached", () => {
    const head = truncateHeadLines(lines, 10);
    const tail = truncateTailLines(lines, 10);
    expect(head.truncated).toBe(false);
    expect(tail.truncated).toBe(false);
    expect(head.content).toBe(lines);
  });
});

describe("spillIfNeeded (D65)", () => {
  it("does not touch the writer within budget", async () => {
    let writes = 0;
    const writer: SpillWriter = {
      async write(content) {
        writes += 1;
        return ok(`/tmp/${content.length}.log`);
      },
    };
    const result = await spillIfNeeded(writer, "small", { maxBytes: 100 });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.truncated).toBe(false);
      expect(result.value.display).toBe("small");
      expect(result.value.spillPath).toBeUndefined();
    }
    expect(writes).toBe(0);
  });

  it("writes the FULL content and returns a referenced display", async () => {
    let captured = "";
    const writer: SpillWriter = {
      async write(content) {
        captured = content;
        return ok("/tmp/spill/full.log");
      },
    };
    const full = "FULL-HEAD" + "z".repeat(500) + "FULL-TAIL";
    const result = await spillIfNeeded(writer, full, { maxBytes: 80 });
    expect(result.ok).toBe(true);
    if (!result.ok) {
      throw new Error("expected ok");
    }
    expect(result.value.truncated).toBe(true);
    expect(captured).toBe(full);
    expect(result.value.spillPath).toBe("/tmp/spill/full.log");
    expect(result.value.display).toContain("bytes truncated");
    expect(result.value.display).toContain("full output written to: /tmp/spill/full.log");
    expect(result.value.display).toContain("FULL-HEAD");
    expect(result.value.display).toContain("FULL-TAIL");
    expect(utf8ByteLength(result.value.display.replace(/\nfull output written to:.*$/, ""))).toBeLessThanOrEqual(80);
  });

  it("surfaces writer failures instead of pretending the spill exists", async () => {
    const failure: Result<string, FsError> = err(fsError("io_error", "disk full"));
    const writer: SpillWriter = {
      async write() {
        return failure;
      },
    };
    const result = await spillIfNeeded(writer, "x".repeat(200), { maxBytes: 10 });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.kind).toBe("io_error");
    }
  });
});
