import { describe, expect, it } from "vitest";
import { NodeShellEnv, createBashTool } from "../src/tools/bash-tool.ts";

const shell = new NodeShellEnv();
const tool = createBashTool(shell);

describe("bash tool (D36)", () => {
  it("runs a command and reports exit code with stdout", async () => {
    const output = await tool.execute({ command: "echo hello" });
    expect(output).toContain("exit code: 0");
    expect(output).toContain("hello");
  });

  it("captures non-zero exit codes instead of throwing", async () => {
    const output = await tool.execute({ command: "node -e 'process.exit(3)'" });
    expect(output).toContain("exit code: 3");
  });

  it("kills long-running commands on timeout", async () => {
    const output = await tool.execute({
      command: "node -e 'setTimeout(() => {}, 10000)'",
      timeoutMs: 30,
    });
    expect(output).toContain("timed out");
  });

  it("truncates oversized output and reports a spill reference", async () => {
    const output = await tool.execute({
      command: `node -e "process.stdout.write('x'.repeat(150000))"`,
    });
    expect(output).toContain("output truncated");
    expect(output).toContain("spill reference");
  });

  it("propagates shell-level failures as typed errors", async () => {
    const fakeShell = {
      async exec() {
        return {
          ok: false as const,
          error: { kind: "io_error" as const, message: "spawn failed" },
        };
      },
    };
    const brokenTool = createBashTool(fakeShell);
    await expect(brokenTool.execute({ command: "whatever" })).rejects.toThrow(/io_error/);
  });
});
