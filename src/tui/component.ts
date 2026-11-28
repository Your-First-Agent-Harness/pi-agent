/**
 * D77：TUI 组件契约与基础组件。
 *
 * PI 源码对照：packages/tui/src/tui.ts 的 Component 接口、components/ 目录。
 * 教学版组件模型：每个组件把自己渲染成「确定宽度的字符串行数组」，
 * 容器组件负责拼接子节点。main screen 与 alternate screen 两个渲染器
 * 消费同一棵组件树，因此输出缓冲的一致性是结构保证而不是巧合。
 */

import type { KeyEvent } from "./keys.ts";

export interface RenderContext {
  /** 可用列数；组件输出不得超过该宽度。 */
  width: number;
  /** 可用行数；超出由渲染器决定截断，组件本身不滚动。 */
  height: number;
}

export interface TuiComponent {
  readonly id: string;
  /** 焦点状态由 Tui 容器设置；可聚焦组件据此显示光标标记。 */
  focused: boolean;
  render(ctx: RenderContext): string[];
  /** 返回 true 表示事件已消费；未实现的组件返回 false 让事件继续冒泡。 */
  onKey?(event: KeyEvent): boolean;
}

/** 可见宽度（按终端列，简单口径：码点数，ANSI 序列由上层保证不进入文本）。 */
export function visibleWidth(text: string): number {
  return Array.from(text).length;
}

/** 按列硬裁剪，超出加省略标记；不处理 ANSI，组件文本必须是纯字符串。 */
export function clipToWidth(text: string, width: number): string {
  const chars = Array.from(text);
  if (chars.length <= width) {
    return text.padEnd(width, " ");
  }
  if (width <= 1) {
    return "…".padEnd(width, " ");
  }
  return `${chars.slice(0, width - 1).join("")}…`;
}

// ---------------------------------------------------------------------------
// Text：多行文本块
// ---------------------------------------------------------------------------

export class Text implements TuiComponent {
  focused = false;

  constructor(
    readonly id: string,
    private text: string,
  ) {}

  setText(text: string): void {
    this.text = text;
  }

  render(ctx: RenderContext): string[] {
    const lines = this.text.split("\n");
    return lines.map((line) => clipToWidth(line, ctx.width));
  }
}

// ---------------------------------------------------------------------------
// VStack：纵向排列，子组件共享全宽
// ---------------------------------------------------------------------------

export class VStack implements TuiComponent {
  focused = false;
  readonly children: TuiComponent[] = [];

  constructor(readonly id: string) {}

  addChild(child: TuiComponent): this {
    this.children.push(child);
    return this;
  }

  render(ctx: RenderContext): string[] {
    const lines: string[] = [];
    for (const child of this.children) {
      lines.push(...child.render(ctx));
    }
    return lines;
  }

  onKey(event: KeyEvent): boolean {
    const focused = this.children.find((child) => child.focused);
    return focused?.onKey?.(event) ?? false;
  }
}

// ---------------------------------------------------------------------------
// HStack：横向排列，按权重分配列宽
// ---------------------------------------------------------------------------

export class HStack implements TuiComponent {
  focused = false;
  readonly children: Array<{ component: TuiComponent; weight: number }> = [];

  constructor(readonly id: string) {}

  addChild(component: TuiComponent, weight = 1): this {
    this.children.push({ component, weight });
    return this;
  }

  render(ctx: RenderContext): string[] {
    const totalWeight = this.children.reduce((sum, entry) => sum + entry.weight, 0);
    let consumed = 0;
    const rendered = this.children.map((entry, index) => {
      const isLast = index === this.children.length - 1;
      // 最后一个吃掉取整余量，保证总宽严格等于 ctx.width
      const width = isLast
        ? ctx.width - consumed
        : Math.floor((ctx.width * entry.weight) / totalWeight);
      consumed += width;
      return entry.component.render({ ...ctx, width });
    });
    const height = Math.max(...rendered.map((lines) => lines.length), 0);
    const rows: string[] = [];
    for (let row = 0; row < height; row += 1) {
      rows.push(rendered.map((lines) => lines[row] ?? "").join(""));
    }
    return rows;
  }
}

// ---------------------------------------------------------------------------
// Box：带标题的边框容器
// ---------------------------------------------------------------------------

export class Box implements TuiComponent {
  focused = false;

  constructor(
    readonly id: string,
    private readonly title: string,
    private readonly child: TuiComponent,
  ) {}

  render(ctx: RenderContext): string[] {
    const innerWidth = Math.max(1, ctx.width - 2);
    const title = clipToWidth(this.title, Math.max(1, innerWidth - 3)).trimEnd();
    // 行宽恒为 innerWidth + 2：┌ + 空格 + 标题 + 空格 + 填充 + ┐
    const fill = Math.max(0, innerWidth - visibleWidth(title) - 2);
    const header = `┌ ${title} ${"─".repeat(fill)}┐`;
    const footer = `└${"─".repeat(innerWidth)}┘`;
    const body = this.child.render({ ...ctx, width: innerWidth }).map(
      (line) => `│${line}│`,
    );
    return [header, ...body, footer];
  }
}
