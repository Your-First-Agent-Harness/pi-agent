/**
 * D79：Loader——确定性旋转指示器。
 *
 * PI 源码对照：packages/tui/src/components/loader.ts、cancellable-loader.ts。
 * 教学版不内置定时器：帧号由外部 tick 推进，测试零等待即可断言全部帧；
 * 真实 TUI 在渲染循环里每次 tick 调 advance()。
 */

import type { RenderContext, TuiComponent } from "../component.ts";

const FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

export class Loader implements TuiComponent {
  focused = false;
  private tick = 0;

  constructor(
    readonly id: string,
    private readonly label: string,
  ) {}

  advance(): void {
    this.tick += 1;
  }

  /** 测试与快照可直接设定帧位。 */
  setTick(tick: number): void {
    this.tick = Math.max(0, tick);
  }

  render(_ctx: RenderContext): string[] {
    const frame = FRAMES[this.tick % FRAMES.length]!;
    return [`${frame} ${this.label}`];
  }
}
