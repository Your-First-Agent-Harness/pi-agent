import { describe, expect, it } from "vitest";
import { createReadTool } from "../src/tools/read-tool.ts";
import { createWriteTool } from "../src/tools/write-tool.ts";
import type { ExecutionEnv } from "../src/tools/execution-env.ts";
import { err, fsError, ok } from "../src/tools/result.ts";

/** 内存替身环境：证明工具只依赖 ExecutionEnv 抽象，不直接碰 node:fs。 */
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

describe("tools against an injected fake env (D31)", () => {
  it("read surfaces Result errors as typed thrown errors", async () => {
    const tool = createReadTool(new FakeEnv());
    await expect(tool.execute({ path: "ghost.txt" })).rejects.toThrow(/not_found/);
  });

  it("write and read compose through the abstraction with no real fs", async () => {
    const env = new FakeEnv();
    const write = createWriteTool(env, "/workspace");
    const read = createReadTool(env);

    expect(await write.execute({ path: "a.txt", content: "line" })).toContain("wrote");
    const output = await read.execute({ path: "/workspace/a.txt" });
    expect(output).toBe("1\tline");
  });

  it("path guard rejects before the env is ever called", async () => {
    const env = new FakeEnv();
    const write = createWriteTool(env, "/workspace");
    await expect(
      write.execute({ path: "../escape.txt", content: "x" }),
    ).rejects.toThrow(/invalid_path/);
    expect(env.files.size).toBe(0);
  });
});
