import { describe, expect, it } from "vitest";
import { readFile } from "node:fs/promises";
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

  it("D50: caps stderr as well so error spam cannot bypass the output limit", async () => {
    const output = await tool.execute({
      command: `node -e "process.stderr.write('y'.repeat(150000))"`,
    });
    expect(output).toContain("output truncated");
    // 100KB 上限 + 头部说明，断言有界而不是精确长度
    expect(output.length).toBeLessThan(102_000);
  });

  it("D50: writes the retained output to a real spill file", async () => {
    const output = await tool.execute({
      command: `node -e "process.stdout.write('SPILL-MARKER-' + 'z'.repeat(120000))"`,
    });
    const match = output.match(/spill reference: (.+)/);
    expect(match?.[1]).toBeTruthy();
    const onDisk = await readFile(match![1]!, "utf8");
    expect(onDisk).toContain("SPILL-MARKER-");
    expect(onDisk).toContain("output truncated at");
  });

  it("D65: truncates multibyte output without splitting a UTF-8 character", async () => {
    // 6 万个汉字 = 180,000 字节，远超 100KB 上限
    const output = await tool.execute({
      command: `node -e "process.stdout.write('头' + '中'.repeat(60000) + '尾')"`,
    });
    expect(output).toContain("bytes truncated");
    expect(output).not.toContain("�");
    expect(output).toContain("头");
    expect(output).toContain("尾");

    const match = output.match(/spill reference: (.+)/);
    expect(match?.[1]).toBeTruthy();
    const onDisk = await readFile(match![1]!, "utf8");
    // spill 保存完整输出且仍是合法 UTF-8（readFile 成功解码即证明）
    expect(onDisk).toContain("头");
    expect(onDisk).toContain("尾");
    expect(onDisk).not.toContain("�");
    expect([...onDisk].filter((char) => char === "中").length).toBe(60000);
  });

  it("D50: timeout reaps the whole process group, not only the shell", async () => {
    // 子进程留在 shell 的进程组内（不 detached），组长被 SIGKILL 后它应一起消失
    await tool.execute({
      command:
        "node -e \"require('child_process').spawn('sleep',['30'],{stdio:'ignore'});setTimeout(()=>{},60000)\"",
      timeoutMs: 50,
    });

    // 轮询最多 2s，确认没有残留的 sleep 30
    const probe = new NodeShellEnv();
    let survivors = "";
    for (let i = 0; i < 20; i += 1) {
      const probeResult = await probe.exec("pgrep -f 'sleep 30'", {});
      survivors = probeResult.ok ? probeResult.value.stdout.trim() : "";
      if (!survivors) {
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    expect(survivors).toBe("");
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
