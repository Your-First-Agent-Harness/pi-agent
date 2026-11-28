/**
 * D76：StdinBuffer——跨 chunk 的转义序列拼装与 bracketed paste 状态机。
 *
 * PI 源码对照：packages/tui/src/stdin-buffer.ts。
 * 为什么需要缓冲：`ESC[A`（方向上键）可能分三次 data 事件到达（ESC、[、A），
 * 不缓冲就会把残缺序列误判成普通按键。本模块只负责「分块 → 完整序列」，
 * 序列翻译成 KeyEvent 是 keys.ts 的职责。
 *
 * 纯逻辑、零 I/O：定时器经 options 注入，测试用假调度器零等待驱动。
 */

const ESC = "\x1b";
const BRACKETED_PASTE_START = "\x1b[200~";
const BRACKETED_PASTE_END = "\x1b[201~";
const DEFAULT_FLUSH_MS = 10;

export interface StdinBufferHandlers {
  onSequence(sequence: string): void;
  onPaste(content: string): void;
}

export interface TimerSink {
  setTimeout(fn: () => void, ms: number): ReturnType<typeof setTimeout>;
  clearTimeout(handle: ReturnType<typeof setTimeout>): void;
}

const realTimers: TimerSink = {
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (handle) => clearTimeout(handle),
};

/** CSI 终结字节范围 0x40–0x7E（@ 到 ~）。 */
function isCsiFinal(byte: string): boolean {
  const code = byte.charCodeAt(0);
  return code >= 0x40 && code <= 0x7e;
}

export class StdinBuffer {
  private buffer = "";
  private pasteMode = false;
  private pasteBuffer = "";
  private timer: ReturnType<typeof setTimeout> | null = null;
  private readonly timers: TimerSink;
  private readonly flushMs: number;

  constructor(
    private readonly handlers: StdinBufferHandlers,
    options: { timers?: TimerSink; flushMs?: number } = {},
  ) {
    this.timers = options.timers ?? realTimers;
    this.flushMs = options.flushMs ?? DEFAULT_FLUSH_MS;
  }

  /** 喂入一个 stdin chunk；可能触发任意数量的序列/粘贴回调。 */
  process(chunk: string): void {
    if (chunk.length === 0) {
      return;
    }
    this.cancelTimer();
    this.buffer += chunk;

    if (this.pasteMode) {
      this.processPaste();
      return;
    }
    this.processNormal();
  }

  private processNormal(): void {
    while (this.buffer.length > 0) {
      // bracketed paste 起点可能与普通按键同 chunk 到达
      const pasteStart = this.buffer.indexOf(BRACKETED_PASTE_START);
      if (pasteStart !== -1) {
        this.emitComplete(this.buffer.slice(0, pasteStart));
        this.buffer = this.buffer.slice(pasteStart + BRACKETED_PASTE_START.length);
        this.pasteMode = true;
        this.pasteBuffer = "";
        this.processPaste();
        return;
      }

      if (!this.buffer.startsWith(ESC)) {
        // 普通字符逐个发射（UTF-8 经 setEncoding 后按完整字符到达）
        this.handlers.onSequence(this.buffer[0]!);
        this.buffer = this.buffer.slice(1);
        continue;
      }

      const sequence = this.takeEscapeSequence();
      if (sequence === null) {
        // 序列不完整：等下一个 chunk，超时则强制冲刷残缺部分
        this.scheduleFlush();
        return;
      }
      this.handlers.onSequence(sequence);
    }
  }

  private processPaste(): void {
    this.pasteBuffer += this.buffer;
    this.buffer = "";
    const endIndex = this.pasteBuffer.indexOf(BRACKETED_PASTE_END);
    if (endIndex === -1) {
      // 粘贴内容跨 chunk，继续等
      return;
    }
    const content = this.pasteBuffer.slice(0, endIndex);
    const remaining = this.pasteBuffer.slice(endIndex + BRACKETED_PASTE_END.length);
    this.pasteMode = false;
    this.pasteBuffer = "";
    this.handlers.onPaste(content);
    if (remaining.length > 0) {
      this.process(remaining);
    }
  }

  /**
   * 从 buffer 头部取出一个完整转义序列；不完整返回 null。
   * 支持 CSI（ESC[…终结字节）、SS3（ESC O x）、Alt 组合（ESC + 单字符）、裸 ESC。
   */
  private takeEscapeSequence(): string | null {
    if (this.buffer === ESC) {
      return null;
    }
    const second = this.buffer[1]!;
    if (second === "[") {
      // CSI：找到第一个终结字节；找不到说明还在传输
      for (let i = 2; i < this.buffer.length; i += 1) {
        if (isCsiFinal(this.buffer[i]!)) {
          const sequence = this.buffer.slice(0, i + 1);
          this.buffer = this.buffer.slice(i + 1);
          return sequence;
        }
      }
      return null;
    }
    if (second === "O") {
      // SS3：ESC O + 单字节，三字符齐全才算完整
      if (this.buffer.length < 3) {
        return null;
      }
      const sequence = this.buffer.slice(0, 3);
      this.buffer = this.buffer.slice(3);
      return sequence;
    }
    // ESC + 其他单字符（Alt 组合或裸 ESC 后跟字符）：两字符即完整
    const sequence = this.buffer.slice(0, 2);
    this.buffer = this.buffer.slice(2);
    return sequence;
  }

  private emitComplete(text: string): void {
    for (const char of text) {
      this.handlers.onSequence(char);
    }
  }

  private scheduleFlush(): void {
    this.cancelTimer();
    this.timer = this.timers.setTimeout(() => {
      this.timer = null;
      const pending = this.flush();
      for (const sequence of pending) {
        this.handlers.onSequence(sequence);
      }
    }, this.flushMs);
  }

  private cancelTimer(): void {
    if (this.timer !== null) {
      this.timers.clearTimeout(this.timer);
      this.timer = null;
    }
  }

  /** 强制冲刷当前残缺缓冲；返回被冲刷的序列。 */
  flush(): string[] {
    this.cancelTimer();
    if (this.buffer.length === 0) {
      return [];
    }
    const pending = [this.buffer];
    this.buffer = "";
    return pending;
  }

  /** 复位全部状态（含粘贴模式），终端恢复路径调用。 */
  clear(): void {
    this.cancelTimer();
    this.buffer = "";
    this.pasteBuffer = "";
    this.pasteMode = false;
  }

  get isPasteMode(): boolean {
    return this.pasteMode;
  }

  get pendingBytes(): number {
    return this.buffer.length;
  }
}
