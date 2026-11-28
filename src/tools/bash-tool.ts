/**
 * D36：bash 工具与有界命令执行；D50 进程组/真实 spill 加固；
 * D65 截断策略收敛到 truncate.ts（UTF-8 字节口径 + 头中尾分层）。
 *
 * PI 源码对照：packages/agent/src/harness/tools/bash.ts、utils/shell-output.ts。
 * 四道闸：超时 kill 进程组、取消信号、输出上限 + spill 落文件、非零退出码结构化。
 * 独立 ShellEnv 抽象，不与 fs 的 ExecutionEnv 耦合。
 */

import { spawn } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentTool } from "../agent/types.ts";
import { err, fsError, ok, type Result } from "./result.ts";
import { truncateMiddle, utf8ByteLength } from "./truncate.ts";

export interface CommandResult {
  code: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  truncated: boolean;
  spillPath?: string;
}

export interface ShellOptions {
  timeoutMs?: number;
  maxOutputBytes?: number;
  signal?: AbortSignal;
  cwd?: string;
}

export interface ShellEnv {
  exec(command: string, options: ShellOptions): Promise<Result<CommandResult, ReturnType<typeof fsError>>>;
}

const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_OUTPUT = 100_000;

export class NodeShellEnv implements ShellEnv {
  async exec(
    command: string,
    options: ShellOptions,
  ): Promise<Result<CommandResult, ReturnType<typeof fsError>>> {
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const maxOutputBytes = options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT;

    return new Promise((resolve) => {
      // detached：子进程成为新进程组组长，超时可以整组 SIGKILL，孙进程不残留
      const child = spawn(command, {
        shell: true,
        cwd: options.cwd,
        signal: options.signal,
        detached: true,
      });
      // D65：运行期保留完整输出，结束时统一做 UTF-8 字节口径的分层截断；
      // 完整内容进 spill 文件，上下文里只留头部 + 省略标记 + 尾部
      let stdout = "";
      let stderr = "";
      let timedOut = false;
      let settled = false;

      const killProcessGroup = (): void => {
        if (child.pid === undefined) {
          child.kill("SIGKILL");
          return;
        }
        try {
          // 负 pid = 进程组；同组内未脱离的孙进程一起被回收
          process.kill(-child.pid, "SIGKILL");
        } catch (error) {
          // ESRCH：组已退出；兜底直接杀 shell
          if ((error as NodeJS.ErrnoException).code !== "ESRCH") {
            child.kill("SIGKILL");
          }
        }
      };

      const timer = setTimeout(() => {
        timedOut = true;
        killProcessGroup();
      }, timeoutMs);

      // setEncoding 走 StringDecoder：跨 chunk 的多字节字符先缓存残字节，
      // 直接 chunk.toString() 会把半个汉字解码成 U+FFFD（D65 多字节测试捕获）
      child.stdout?.setEncoding("utf8");
      child.stderr?.setEncoding("utf8");
      child.stdout?.on("data", (chunk: string) => {
        stdout += chunk;
      });
      child.stderr?.on("data", (chunk: string) => {
        stderr += chunk;
      });

      child.on("error", (error) => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        resolve(err(fsError("io_error", error.message)));
      });

      child.on("close", (code) => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);

        const exceeded =
          utf8ByteLength(stdout) > maxOutputBytes || utf8ByteLength(stderr) > maxOutputBytes;
        const result: CommandResult = {
          code: code ?? -1,
          stdout,
          stderr,
          timedOut,
          truncated: exceeded,
        };
        if (!exceeded) {
          resolve(ok(result));
          return;
        }

        // 上下文只持有界展示文本；多字节字符由 truncateMiddle 保证不被切坏
        result.stdout = truncateMiddle(stdout, { maxBytes: maxOutputBytes }).content;
        result.stderr = truncateMiddle(stderr, { maxBytes: maxOutputBytes }).content;

        // spill 引用必须指向真实文件，写入的是未截断的完整输出
        const spillPath = join(tmpdir(), `pi-agent-spill-${process.pid}-${Date.now()}.log`);
        const header = `# pi-agent spill: output truncated at ${maxOutputBytes} bytes per stream\n`;
        void writeFile(
          spillPath,
          `${header}--- stdout ---\n${stdout}\n--- stderr ---\n${stderr}`,
          "utf8",
        ).then(
          () => {
            result.spillPath = spillPath;
            resolve(ok(result));
          },
          (error: unknown) => {
            resolve(err(fsError("io_error", `failed to write spill file: ${String(error)}`)));
          },
        );
      });
    });
  }
}

export function createBashTool(shell: ShellEnv): AgentTool {
  return {
    name: "bash",
    description: "Execute a shell command with bounded time and output.",
    executionMode: "sequential",
    parameters: {
      type: "object",
      properties: {
        command: { type: "string" },
        timeoutMs: { type: "number" },
      },
      required: ["command"],
    },
    async execute(args) {
      const timeoutMs =
        typeof args.timeoutMs === "number" ? args.timeoutMs : DEFAULT_TIMEOUT_MS;
      const result = await shell.exec(String(args.command), {
        timeoutMs: typeof args.timeoutMs === "number" ? args.timeoutMs : undefined,
      });
      if (!result.ok) {
        throw new Error(`${result.error.kind}: ${result.error.message}`);
      }
      const value = result.value;
      if (value.timedOut) {
        return `command timed out after ${timeoutMs}ms`;
      }
      const parts = [
        `exit code: ${value.code}`,
        `stdout:\n${value.stdout}`,
        value.stderr ? `stderr:\n${value.stderr}` : "",
        value.truncated ? `output truncated; spill reference: ${value.spillPath}` : "",
      ];
      return parts.filter(Boolean).join("\n");
    },
  };
}
