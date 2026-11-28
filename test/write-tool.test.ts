import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NodeExecutionEnv } from "../src/tools/execution-env.ts";
import { isProtectedPath, resolveWithin } from "../src/tools/path-guard.ts";
import { createWriteTool } from "../src/tools/write-tool.ts";

describe("path-guard (D30)", () => {
  it("resolves relative paths inside the root", () => {
    const result = resolveWithin("/workspace", "notes/a.txt");
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value).toBe("/workspace/notes/a.txt");
    }
  });

  it("rejects parent traversal and root-escaping absolute paths", () => {
    const escape = resolveWithin("/workspace", "../secret.txt");
    expect(escape.ok).toBe(false);
    if (!escape.ok) {
      expect(escape.error.kind).toBe("invalid_path");
    }
    const outside = resolveWithin("/workspace", "/etc/passwd");
    expect(outside.ok).toBe(false);
  });

  it("flags protected env files", () => {
    expect(isProtectedPath(".env")).toBe(true);
    expect(isProtectedPath("config/.env.local")).toBe(true);
    expect(isProtectedPath("src/a.ts")).toBe(false);
    expect(resolveWithin("/workspace", ".env").ok).toBe(false);
  });
});

describe("write tool (D30)", () => {
  const created: string[] = [];
  const env = new NodeExecutionEnv();

  async function workspace(): Promise<{ root: string; tool: ReturnType<typeof createWriteTool> }> {
    const root = await mkdtemp(join(tmpdir(), "pi-agent-"));
    created.push(root);
    const tool = createWriteTool(env, root);
    return { root, tool };
  }

  afterEach(async () => {
    while (created.length > 0) {
      const dir = created.pop();
      if (dir) {
        await rm(dir, { recursive: true, force: true });
      }
    }
  });

  it("creates a file with parent directories", async () => {
    const { root, tool } = await workspace();
    const output = await tool.execute({ path: "nested/a.txt", content: "hi" });
    expect(output).toContain("wrote");
    expect(await readFile(join(root, "nested/a.txt"), "utf8")).toBe("hi");
  });

  it("refuses overwrite unless explicitly allowed", async () => {
    const { tool } = await workspace();
    await tool.execute({ path: "a.txt", content: "first" });
    await expect(tool.execute({ path: "a.txt", content: "second" })).rejects.toThrow(
      /already_exists/,
    );
    const allowed = await tool.execute({
      path: "a.txt",
      content: "second",
      overwrite: true,
    });
    expect(allowed).toContain("wrote");
  });

  it("blocks traversal and protected names before touching the fs", async () => {
    const { tool } = await workspace();
    await expect(tool.execute({ path: "../escape.txt", content: "x" })).rejects.toThrow(
      /invalid_path/,
    );
    await expect(tool.execute({ path: ".env", content: "x" })).rejects.toThrow(
      /permission_denied/,
    );
  });
});
