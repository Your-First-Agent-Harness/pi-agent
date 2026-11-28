/**
 * D79：Markdown 简化渲染。
 *
 * PI 源码对照：packages/tui/src/components/markdown.ts。
 * 教学版只覆盖终端最常见的子集，块级：#/##/### 标题、"- " 列表、空行；
 * 行内：**bold**、`code`。不支持表格/嵌套/引用，遇到不认识的语法按纯文本输出。
 * 输出仍是纯字符串行（不带 ANSI 颜色），样式由后续组件层叠加。
 */

import type { RenderContext, TuiComponent } from "../component.ts";
import { clipToWidth } from "../component.ts";

function renderInline(text: string): string {
  return text
    .replace(/\*\*([^*]+)\*\*/g, "<bold>$1</bold>")
    .replace(/`([^`]+)`/g, "<code>$1</code>");
}

export function renderMarkdown(markdown: string): string[] {
  const lines: string[] = [];
  for (const raw of markdown.split("\n")) {
    const heading = /^(#{1,3})\s+(.*)$/.exec(raw);
    if (heading) {
      const level = heading[1]!.length;
      lines.push(`${"#".repeat(level)} ${renderInline(heading[2]!)}`);
      continue;
    }
    const bullet = /^-\s+(.*)$/.exec(raw);
    if (bullet) {
      lines.push(`• ${renderInline(bullet[1]!)}`);
      continue;
    }
    lines.push(renderInline(raw));
  }
  return lines;
}

export class Markdown implements TuiComponent {
  focused = false;

  constructor(
    readonly id: string,
    private markdown: string,
  ) {}

  setMarkdown(markdown: string): void {
    this.markdown = markdown;
  }

  render(ctx: RenderContext): string[] {
    return renderMarkdown(this.markdown).map((line) => clipToWidth(line, ctx.width));
  }
}
