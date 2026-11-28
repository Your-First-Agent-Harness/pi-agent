import { describe, expect, it } from "vitest";
import {
  createUnifiedDiff,
  findUniqueMatch,
  replaceOnce,
} from "../src/tools/edit-diff.ts";
import { createEditTool } from "../src/tools/edit-tool.ts";
import type { ExecutionEnv } from "../src/tools/execution-env.ts";
import { err, fsError, ok } from "../src/tools/result.ts";

class FakeEnv implements ExecutionEnv {
  readonly files = new Map<string, string>();

  async readTextFile(path: string) {
    const content = this.files.get(path);
    return content === undefined
      ? err(fsError("not_found", "missing", path))
      : ok(content);
  }

  async writeTextFile(path: string, content: string) {
    this.files.set(path, content);
    return ok(undefined);
  }

  async pathExists(path: string) {
    return this.files.has(path);
  }
}

describe("findUniqueMatch", () => {
  it("locates a unique match with its 1-based line number", () => {
    const content = "alpha\nbeta\ngamma";
    expect(findUniqueMatch(content, "beta")).toEqual({ index: 6, line: 2 });
  });

  it("throws on zero and multiple matches", () => {
    expect(() => findUniqueMatch("a\na", "b")).toThrow(/not found/);
    expect(() => findUniqueMatch("a\na", "a")).toThrow(/ambiguous/);
    expect(() => findUniqueMatch("x", "")).toThrow(/must not be empty/);
  });
});

describe("replaceOnce and unified diff", () => {
  it("replaces exactly one occurrence", () => {
    expect(replaceOnce("one two", "two", "three")).toBe("one three");
  });

  it("renders a unified diff with hunk header and -/+ lines", () => {
    const diff = createUnifiedDiff("a.txt", "line\nold\nend", "line\nnew\nend");
    expect(diff).toContain("--- a/a.txt");
    expect(diff).toContain("+++ b/a.txt");
    expect(diff).toContain("-old");
    expect(diff).toContain("+new");
  });
});

describe("edit tool (D34)", () => {
  it("edits a file and returns the diff", async () => {
    const env = new FakeEnv();
    env.files.set("/workspace/a.txt", "alpha\nbeta\ngamma");
    const tool = createEditTool(env, "/workspace");

    const output = await tool.execute({
      path: "a.txt",
      oldString: "beta",
      newString: "BETA",
    });
    expect(output).toContain("-beta");
    expect(env.files.get("/workspace/a.txt")).toBe("alpha\nBETA\ngamma");
  });

  it("propagates not-found and ambiguous errors", async () => {
    const env = new FakeEnv();
    env.files.set("/workspace/a.txt", "x\nx");
    const tool = createEditTool(env, "/workspace");

    await expect(
      tool.execute({ path: "missing.txt", oldString: "a", newString: "b" }),
    ).rejects.toThrow(/not_found/);
    await expect(
      tool.execute({ path: "a.txt", oldString: "x", newString: "y" }),
    ).rejects.toThrow(/ambiguous/);
  });
});
