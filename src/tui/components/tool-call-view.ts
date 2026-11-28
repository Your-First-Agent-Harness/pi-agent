/**
 * D81：工具调用折叠视图。
 *
 * Agent 一次回复可能带多个工具调用，全部展开会刷爆终端；默认折叠成单行
 * （▸ 标记 + 工具名 + 参数摘要），展开后显示完整参数与结果。
 * 状态由组件自持，toggle 翻转；渲染始终是纯字符串行。
 */

import type { RenderContext, TuiComponent } from "../component.ts";
import { clipToWidth } from "../component.ts";

export interface ToolCallViewData {
  name: string;
  args: Record<string, unknown>;
  result?: string;
}

function summarizeArgs(args: Record<string, unknown>): string {
  const entries = Object.entries(args);
  if (entries.length === 0) {
    return "(no args)";
  }
  return entries
    .map(([key, value]) => {
      const text = typeof value === "string" ? value : JSON.stringify(value);
      return `${key}=${text}`;
    })
    .join(" ");
}

export class ToolCallView implements TuiComponent {
  focused = false;
  private expanded = false;

  constructor(
    readonly id: string,
    private data: ToolCallViewData,
  ) {}

  toggle(): void {
    this.expanded = !this.expanded;
  }

  get isExpanded(): boolean {
    return this.expanded;
  }

  render(ctx: RenderContext): string[] {
    const header = `${this.expanded ? "▾" : "▸"} tool ${this.data.name} — ${summarizeArgs(this.data.args)}`;
    if (!this.expanded) {
      return [clipToWidth(header, ctx.width)];
    }
    const lines = [clipToWidth(header, ctx.width), `  args: ${JSON.stringify(this.data.args)}`];
    if (this.data.result !== undefined) {
      for (const line of this.data.result.split("\n")) {
        lines.push(clipToWidth(`  result: ${line}`, ctx.width));
      }
    }
    return lines;
  }
}
