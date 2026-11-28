/**
 * D77：双渲染器——main screen 与 alternate screen 共享同一份行缓冲逻辑。
 *
 * PI 源码对照：packages/tui/src/tui-main-screen.ts、tui-alt-screen.ts。
 * 关键教学点：两个渲染器的差异只在「外壳转义序列」，组件树产出的行缓冲
 * 必须逐字节一致，因此快照测试可以对两个渲染器做同一断言。
 */

import type { RenderContext, TuiComponent } from "./component.ts";

/** 组件树 → 行缓冲（不含任何控制序列），两个渲染器共用。 */
export function renderLines(tree: TuiComponent, ctx: RenderContext): string[] {
  return tree.render(ctx).slice(0, ctx.height);
}

export interface Renderer {
  readonly kind: "main" | "alternate";
  /** 产出可直接写入终端的完整帧。 */
  frame(tree: TuiComponent, ctx: RenderContext): string;
}

/**
 * main screen：行缓冲直接拼接，适合行缓冲/管道与非 TTY 降级，
 * 帧之间只追加换行，不做光标定位（差分渲染在 D78 加入 alternate 路径）。
 */
export class MainScreenRenderer implements Renderer {
  readonly kind = "main" as const;

  frame(tree: TuiComponent, ctx: RenderContext): string {
    return renderLines(tree, ctx).join("\n");
  }
}

const ENTER_ALT_SCREEN = "\x1b[?1049h";
const EXIT_ALT_SCREEN = "\x1b[?1049l";
const CLEAR_SCREEN = "\x1b[2J\x1b[H";

/**
 * alternate screen：进入备用缓冲（退出自动还原原屏幕内容），
 * 每帧先清屏再把同一行缓冲写到左上角。
 */
export class AltScreenRenderer implements Renderer {
  readonly kind = "alternate" as const;

  frame(tree: TuiComponent, ctx: RenderContext): string {
    return `${ENTER_ALT_SCREEN}${CLEAR_SCREEN}${renderLines(tree, ctx).join("\n")}${EXIT_ALT_SCREEN}`;
  }
}

/** 去掉帧外壳，返回纯行缓冲，供两个渲染器做一致性快照对比。 */
export function innerBuffer(frame: string, kind: Renderer["kind"]): string {
  if (kind === "main") {
    return frame;
  }
  return frame
    .replace(ENTER_ALT_SCREEN, "")
    .replace(CLEAR_SCREEN, "")
    .replace(EXIT_ALT_SCREEN, "");
}
