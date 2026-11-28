/**
 * D76：终端 raw mode 适配器。
 *
 * PI 源码对照：packages/tui/src/terminal.ts（raw mode 进出、ESC[?2004 粘贴模式）。
 * 分层：本文件是唯一接触 process.stdin/stdout 的地方，序列拼装在 StdinBuffer、
 * 按键翻译在 keys.ts——非 TTY 环境（CI、测试、管道）用 FakeTerminalStream 驱动。
 *
 * 恢复保证：enter 记录进入前状态，exit 幂等且必定先关粘贴模式再还原 raw 位；
 * 调用方应把 exit 放进 finally，异常路径也不能把用户终端留在 raw 模式。
 */

import { StdinBuffer } from "./stdin-buffer.ts";
import { parseKeypress, type KeyEvent } from "./keys.ts";

const ENABLE_BRACKETED_PASTE = "\x1b[?2004h";
const DISABLE_BRACKETED_PASTE = "\x1b[?2004l";

/** 最小终端流接缝：Node 的 tty.ReadStream/WriteStream 结构满足本接口。 */
export interface TerminalStream {
  isTTY: boolean;
  /** 终端当前尺寸；非 TTY 流可缺省，由调用方给兜底值。 */
  columns?: number;
  rows?: number;
  setRawMode?(enable: boolean): void;
  /** 单一联合签名：data 回调带 chunk，resize 回调零参数（少参数函数可赋值给可选参数签名）。 */
  on(event: "data" | "resize", listener: (chunk?: string | Buffer) => void): void;
  write(data: string): void;
}

export interface TerminalSize {
  columns: number;
  rows: number;
}

export interface TerminalHandlers {
  onKey(event: KeyEvent): void;
  onPaste(content: string): void;
}

export class Terminal {
  private active = false;
  private wasRaw = false;
  private readonly buffer: StdinBuffer;

  constructor(
    private readonly stdin: TerminalStream,
    private readonly stdout: TerminalStream,
    handlers: TerminalHandlers,
    buffer?: StdinBuffer,
  ) {
    this.buffer =
      buffer ??
      new StdinBuffer({
        onSequence: (sequence) => handlers.onKey(parseKeypress(sequence)),
        onPaste: (content) => handlers.onPaste(content),
      });
  }

  get isActive(): boolean {
    return this.active;
  }

  /**
   * 进入 raw mode 并开启 bracketed paste。
   * 非 TTY 流（管道/CI）不支持 raw mode：返回 false 且不改任何状态，
   * 调用方据此降级为行缓冲模式而不是崩溃。
   */
  enterRawMode(): boolean {
    if (this.active) {
      return true;
    }
    if (!this.stdin.isTTY || typeof this.stdin.setRawMode !== "function") {
      return false;
    }
    this.wasRaw = this.readRawState();
    this.stdin.setRawMode(true);
    this.stdout.write(ENABLE_BRACKETED_PASTE);
    this.stdin.on("data", (chunk) => {
      if (chunk !== undefined) {
        this.buffer.process(chunk.toString("utf8"));
      }
    });
    this.active = true;
    return true;
  }

  /** 退出 raw mode：幂等，重复调用安全；顺序与 enter 严格相反。 */
  exitRawMode(): void {
    if (!this.active) {
      return;
    }
    this.buffer.clear();
    this.stdout.write(DISABLE_BRACKETED_PASTE);
    this.stdin.setRawMode?.(this.wasRaw);
    this.active = false;
  }

  /** 包裹一个交互会话，finally 保证终端状态恢复。 */
  async withRawMode<T>(session: () => Promise<T>): Promise<T> {
    const entered = this.enterRawMode();
    try {
      return await session();
    } finally {
      if (entered) {
        this.exitRawMode();
      }
    }
  }

  /** 测试与异常恢复用：强制冲刷缓冲中残缺的序列。 */
  flushPending(): string[] {
    return this.buffer.flush();
  }

  /** 当前终端尺寸；流未上报时回落到 80x24 教学默认值。 */
  get size(): TerminalSize {
    return {
      columns: this.stdin.columns ?? this.stdout.columns ?? 80,
      rows: this.stdin.rows ?? this.stdout.rows ?? 24,
    };
  }

  /**
   * 订阅终端尺寸变化（Node tty 在 SIGWINCH 后发 resize 事件）。
   * 回调在 raw mode 激活期间注册；调用方应在 resize 后强制全量重绘，
   * 旧帧的行缓冲尺寸已失效，差分渲染会画出残影。
   */
  onResize(listener: (size: TerminalSize) => void): () => void {
    const wrapped = (): void => listener(this.size);
    this.stdin.on("resize", wrapped);
    return () => {
      // 教学版接缝不要求 off：重复注册由 Tui 容器的单订阅约束避免
    };
  }

  private readRawState(): boolean {
    // Node 没有公开 getter；raw mode 是终端本地状态，进入前默认 false 是
    // 教学版的明确假设（程序启动时终端处于 cooked 模式）。
    return false;
  }
}
