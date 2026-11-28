/**
 * D78：差分渲染与 CSI 2026 同步输出。
 *
 * PI 源码对照：packages/tui/src/tui-main-screen.ts 的差分行输出、
 * tui-alt-screen.ts 的 BEGIN/END_SYNCHRONIZED_OUTPUT。
 *
 * 两个教学目标：
 * 1. 只输出变化行：缓存上一帧行缓冲，行级 diff 后只发「光标定位 + 该行 + 清到行尾」，
 *    帧变短时额外发空白行清掉残影
 * 2. CSI 2026 把一次帧更新包成原子操作，终端在 end 标记前不重绘，消除撕裂/闪烁
 *
 * 纯字符串拼装、零 I/O，输出字节最小化可用快照断言。
 */

export const BEGIN_SYNC = "\x1b[?2026h";
export const END_SYNC = "\x1b[?2026l";
export const ERASE_TO_EOL = "\x1b[K";

function moveTo(row: number): string {
  // 终端行列从 1 开始
  return `\x1b[${row + 1};1H`;
}

export interface LineUpdate {
  row: number;
  text: string;
  /** true 时这是帧变短产生的清屏行，text 为空串。 */
  clear: boolean;
}

/** 行级 diff：按行号比较两帧，只返回内容不同的行；新帧更短时补清屏行。 */
export function diffLines(previous: string[], next: string[]): LineUpdate[] {
  const updates: LineUpdate[] = [];
  const shared = Math.min(previous.length, next.length);
  for (let row = 0; row < shared; row += 1) {
    if (previous[row] !== next[row]) {
      updates.push({ row, text: next[row]!, clear: false });
    }
  }
  for (let row = next.length; row < previous.length; row += 1) {
    updates.push({ row, text: "", clear: true });
  }
  return updates;
}

export interface DiffFrame {
  /** 实际写入终端的字节；无变化时为空串（连同步包裹也不发）。 */
  output: string;
  updates: LineUpdate[];
  /** 是否走了强制全量重绘路径。 */
  fullRedraw: boolean;
}

/**
 * 差分渲染器：持有上一帧缓冲，逐帧输出最小 CSI 指令。
 * 首帧与 forceRedraw 后走全量路径；之后只有变化行进输出。
 */
export class DiffRenderer {
  private previous: string[] | null = null;

  /** 计算下一帧的最小输出；同时更新内部缓冲。 */
  render(next: string[], options: { force?: boolean } = {}): DiffFrame {
    if (this.previous === null || options.force) {
      const updates = next.map((text, row) => ({ row, text, clear: false }));
      this.previous = [...next];
      return {
        output: this.wrap(updates),
        updates,
        fullRedraw: true,
      };
    }

    const updates = diffLines(this.previous, next);
    this.previous = [...next];
    if (updates.length === 0) {
      // 零变化：一个字节都不发，同步包裹也没有意义
      return { output: "", updates, fullRedraw: false };
    }
    return {
      output: this.wrap(updates),
      updates,
      fullRedraw: false,
    };
  }

  /** 下一帧强制全量重绘（终端尺寸变化、备用屏切换后调用）。 */
  forceRedraw(next: string[]): DiffFrame {
    return this.render(next, { force: true });
  }

  /** 清空缓存：下一次 render 自动走全量路径，但不产生输出。 */
  reset(): void {
    this.previous = null;
  }

  private wrap(updates: LineUpdate[]): string {
    const body = updates
      .map((update) => `${moveTo(update.row)}${update.text}${ERASE_TO_EOL}`)
      .join("");
    return `${BEGIN_SYNC}${body}${END_SYNC}`;
  }
}

/**
 * 滚动视口：内容行不变，只改变可见窗口；滚动是应用自持状态，
 * 不依赖终端自身的 scrollback（备用屏没有历史缓冲）。
 */
export class Viewport {
  private offset = 0;

  constructor(
    private readonly height: number,
    private content: string[] = [],
  ) {}

  setContent(content: string[]): void {
    this.content = content;
    this.offset = this.clamp(this.offset);
  }

  scrollDown(lines = 1): void {
    this.offset = this.clamp(this.offset + lines);
  }

  scrollUp(lines = 1): void {
    this.offset = this.clamp(this.offset - lines);
  }

  scrollToBottom(): void {
    this.offset = this.maxOffset();
  }

  /** 当前可见行（窗口超出内容时由调用方补齐空行）。 */
  visibleLines(): string[] {
    return this.content.slice(this.offset, this.offset + this.height);
  }

  get scrollOffset(): number {
    return this.offset;
  }

  get canScrollDown(): boolean {
    return this.offset < this.maxOffset();
  }

  get canScrollUp(): boolean {
    return this.offset > 0;
  }

  private maxOffset(): number {
    return Math.max(0, this.content.length - this.height);
  }

  private clamp(value: number): number {
    return Math.min(Math.max(0, value), this.maxOffset());
  }
}
