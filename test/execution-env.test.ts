import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NodeExecutionEnv } from "../src/tools/execution-env.ts";

describe("NodeExecutionEnv", () => {
  const created: string[] = [];
  const env = new NodeExecutionEnv();

  async function tempDir(): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), "pi-agent-"));
    created.push(dir);
    return dir;
  }

  afterEach(async () => {
    while (created.length > 0) {
      const dir = created.pop();
      if (dir) {
        await rm(dir, { recursive: true, force: true });
      }
    }
  });

  it("writes and reads a text file round trip", async () => {
    const dir = await tempDir();
    const path = join(dir, "a.txt");

    const write = await env.writeTextFile(path, "hello", { ensureParent: true });
    expect(write.ok).toBe(true);
    const read = await env.readTextFile(path);
    expect(read).toEqual({ ok: true, value: "hello" });
    expect(await env.pathExists(path)).toBe(true);
  });

  it("refuses overwrite by default and allows it explicitly", async () => {
    const dir = await tempDir();
    const path = join(dir, "b.txt");
    await writeFile(path, "first");

    const refused = await env.writeTextFile(path, "second");
    expect(refused.ok).toBe(false);
    if (!refused.ok) {
      expect(refused.error.kind).toBe("already_exists");
    }

    const allowed = await env.writeTextFile(path, "second", { overwrite: true });
    expect(allowed.ok).toBe(true);
    const read = await env.readTextFile(path);
    expect(read).toEqual({ ok: true, value: "second" });
  });

  it("returns not_found for a missing file", async () => {
    const dir = await tempDir();
    const result = await env.readTextFile(join(dir, "missing.txt"));
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.kind).toBe("not_found");
      expect(result.error.path).toContain("missing.txt");
    }
  });

  it("creates missing parent directories when requested", async () => {
    const dir = await tempDir();
    const nested = join(dir, "nested", "deep", "c.txt");
    const result = await env.writeTextFile(nested, "x", { ensureParent: true });
    expect(result.ok).toBe(true);
    expect(await env.pathExists(nested)).toBe(true);
  });
});
