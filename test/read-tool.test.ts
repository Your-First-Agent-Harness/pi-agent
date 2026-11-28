import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentTool } from "../src/agent/types.ts";
import { NodeExecutionEnv } from "../src/tools/execution-env.ts";
import { createReadTool } from "../src/tools/read-tool.ts";

describe("read tool (D29)", () => {
  const created: string[] = [];
  const env = new NodeExecutionEnv();
  const tool: AgentTool = createReadTool(env);

  async function tempFile(content: string): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), "pi-agent-"));
    created.push(dir);
    const path = join(dir, "notes.txt");
    await writeFile(path, content);
    return path;
  }

  afterEach(async () => {
    while (created.length > 0) {
      const dir = created.pop();
      if (dir) {
        await rm(dir, { recursive: true, force: true });
      }
    }
  });

  it("returns numbered lines", async () => {
    const path = await tempFile("alpha\nbeta\ngamma");
    const output = await tool.execute({ path });
    expect(output).toBe("1\talpha\n2\tbeta\n3\tgamma");
  });

  it("respects offset and limit", async () => {
    const path = await tempFile("a\nb\nc\nd\ne");
    const output = await tool.execute({ path, offset: 2, limit: 2 });
    expect(output).toBe("2\tb\n3\tc");
  });

  it("throws a structured error for missing files", async () => {
    await expect(
      tool.execute({ path: join(tmpdir(), "definitely-missing-x.txt") }),
    ).rejects.toThrow(/not_found/);
  });

  it("rejects oversized files", async () => {
    const path = await tempFile("x".repeat(200_001));
    await expect(tool.execute({ path })).rejects.toThrow(/exceeds/);
  });
});
