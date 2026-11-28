import { describe, expect, it } from "vitest";
import {
  CompletionModel,
  ToolCallView,
  completePath,
  fuzzyScore,
} from "../src/tui/index.ts";

const PATHS = [
  "/workspace/src/app.ts",
  "/workspace/src/auth.ts",
  "/workspace/tests/app.test.ts",
  "/workspace/README.md",
  "/workspace/package.json",
];

describe("fuzzy scoring (D81)", () => {
  it("scores subsequence matches and rejects non-matching queries", () => {
    // "apt" 是 "app.ts" 的保序子序列（a-p-…-t），真正不匹配的用不存在的字符
    expect(fuzzyScore("app.ts", "apx")).toBeNull();
    expect(fuzzyScore("app.ts", "at")).not.toBeNull();
    expect(fuzzyScore("app.ts", "")).toBeNull();
  });

  it("rewards earlier and consecutive matches", () => {
    const earlier = fuzzyScore("app.ts", "app")!;
    const later = fuzzyScore("xxapp", "app")!;
    expect(earlier).toBeGreaterThan(later);
  });

  it("is case-insensitive", () => {
    expect(fuzzyScore("README.md", "readme")).not.toBeNull();
  });
});

describe("completePath ranking (D81)", () => {
  it("ranks exact, then prefix, then fuzzy", () => {
    // 绝对路径候选上 "app" 只能走子序列模糊匹配
    const fuzzyResults = completePath(PATHS, "app");
    expect(fuzzyResults[0]?.match).toBe("fuzzy");
    expect(fuzzyResults[0]?.value).toContain("app");

    // 相对/裸名候选上前缀与精确匹配才会出现
    const names = ["app.ts", "auth.ts", "app.test.ts"];
    const prefixResults = completePath(names, "app");
    expect(prefixResults[0]).toMatchObject({ match: "prefix", value: "app.ts" });
    const exact = completePath(names, "auth.ts");
    expect(exact[0]).toMatchObject({ match: "exact" });
  });

  it("returns fuzzy candidates in score order and empty list for empty query", () => {
    const results = completePath(PATHS, "auth");
    expect(results[0]?.value).toBe("/workspace/src/auth.ts");
    expect(completePath(PATHS, "")).toEqual([]);
  });
});

describe("CompletionModel navigation (D81)", () => {
  it("cycles selection and clears safely", () => {
    const model = new CompletionModel();
    const options = model.update(PATHS, "app");
    expect(options.length).toBeGreaterThan(1);
    const first = model.selected?.value;
    model.next();
    expect(model.selected?.value).not.toBe(first);
    model.previous();
    expect(model.selected?.value).toBe(first);
    model.clear();
    expect(model.options).toEqual([]);
    expect(model.next()).toBeUndefined();
  });
});

describe("ToolCallView collapsed rendering (D81)", () => {
  it("renders one collapsed line and expands args and result on toggle", () => {
    const view = new ToolCallView("tc", {
      name: "read",
      args: { path: "/workspace/src/app.ts" },
      result: "file contents",
    });
    const collapsed = view.render({ width: 60, height: 10 });
    expect(collapsed).toHaveLength(1);
    expect(collapsed[0]?.startsWith("▸ tool read")).toBe(true);
    expect(collapsed[0]).toContain("path=/workspace/src/app.ts");

    view.toggle();
    expect(view.isExpanded).toBe(true);
    const expanded = view.render({ width: 60, height: 10 });
    expect(expanded[0]?.startsWith("▾")).toBe(true);
    expect(expanded.some((line) => line.includes("result: file contents"))).toBe(true);
  });

  it("clips long lines to the render width", () => {
    const view = new ToolCallView("tc", {
      name: "bash",
      args: { command: "x".repeat(100) },
    });
    const lines = view.render({ width: 20, height: 10 });
    expect(Array.from(lines[0]!).length).toBe(20);
  });
});
