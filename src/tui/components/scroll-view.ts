/**
 * D79：ScrollView——给任意组件套上滚动窗口。
 *
 * PI 源码对照：packages/tui/src/components/scroll-view.ts。
 * 复用 D78 的 Viewport：内容行不变，滚动只改可见窗口；
 * 右侧滚动条提示位置，应用自持滚动，不依赖终端 scrollback。
 */

import type { KeyEvent } from "../keys.ts";
import type { RenderContext, TuiComponent } from "../component.ts";
import { Viewport } from "../diff-renderer.ts";

export class ScrollView implements TuiComponent {
  focused = false;
  private readonly viewport: Viewport;

  constructor(
    readonly id: string,
    private readonly child: TuiComponent,
    height: number,
  ) {
    this.viewport = new Viewport(height);
  }

  render(ctx: RenderContext): string[] {
    const allLines = this.child.render(ctx);
    this.viewport.setContent(allLines);
    const visible = this.viewport.visibleLines();
    const trackWidth = 1;
    const innerWidth = ctx.width - trackWidth;
    return visible.map((line, index) => {
      const body = line.slice(0, innerWidth).padEnd(innerWidth, " ");
      // 首行显示「还能上滚」、末行显示「还能下滚」，其余行为空白轨道
      const marker =
        index === 0 && this.viewport.canScrollUp
          ? "↑"
          : index === visible.length - 1 && this.viewport.canScrollDown
            ? "↓"
            : " ";
      return body + marker;
    });
  }

  onKey(event: KeyEvent): boolean {
    switch (event.keyId) {
      case "up":
      case "pageUp":
        this.viewport.scrollUp(event.keyId === "pageUp" ? this.pageSize() : 1);
        return true;
      case "down":
      case "pageDown":
        this.viewport.scrollDown(event.keyId === "pageDown" ? this.pageSize() : 1);
        return true;
      default:
        return false;
    }
  }

  scrollToBottom(): void {
    this.viewport.scrollToBottom();
  }

  get offset(): number {
    return this.viewport.scrollOffset;
  }

  private pageSize(): number {
    return Math.max(1, this.viewport.visibleLines().length);
  }
}
