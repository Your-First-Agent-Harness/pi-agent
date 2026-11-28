/**
 * D77：TUI 容器——组件树、焦点、overlay 与输入路由。
 *
 * PI 源码对照：packages/tui/src/tui.ts（TuiBase 的教学精简版）。
 * 职责：
 * - 持有根组件树，addChild 挂载、focus/blur 管理唯一焦点
 * - overlay 栈：临时浮层渲染在最上层，关闭后原树无损
 * - 输入监听：KeyEvent 先给焦点组件，未消费再冒泡到根
 * - 生命周期：mount/unmount 配对，异常路径由 withSession 保证终端恢复
 */

import type { KeyEvent } from "./keys.ts";
import type { Terminal } from "./terminal.ts";
import type { RenderContext, TuiComponent } from "./component.ts";
import type { Renderer } from "./renderer.ts";

export class Tui {
  private readonly root: TuiComponent;
  private focused: TuiComponent | null = null;
  private readonly overlayStack: TuiComponent[] = [];
  private mounted = false;

  constructor(
    root: TuiComponent,
    private readonly terminal: Terminal,
    private readonly renderer: Renderer,
    private readonly context: RenderContext,
  ) {
    this.root = root;
  }

  addChild(child: TuiComponent): void {
    if (!("children" in this.root) || !Array.isArray(this.root.children)) {
      throw new Error("TUI root does not accept children");
    }
    this.root.children.push(child);
  }

  get isMounted(): boolean {
    return this.mounted;
  }

  get focusedComponent(): TuiComponent | null {
    return this.focused;
  }

  focus(component: TuiComponent): void {
    if (this.focused) {
      this.focused.focused = false;
    }
    component.focused = true;
    this.focused = component;
  }

  blur(): void {
    if (this.focused) {
      this.focused.focused = false;
    }
    this.focused = null;
  }

  /** 显示浮层：压栈并自动获得焦点；返回关闭函数。 */
  showOverlay(overlay: TuiComponent): () => void {
    this.overlayStack.push(overlay);
    this.focus(overlay);
    let closed = false;
    return () => {
      if (closed) {
        return;
      }
      closed = true;
      const index = this.overlayStack.indexOf(overlay);
      if (index >= 0) {
        this.overlayStack.splice(index, 1);
      }
      overlay.focused = false;
      if (this.focused === overlay) {
        this.blur();
      }
    };
  }

  get overlayCount(): number {
    return this.overlayStack.length;
  }

  /** 输入事件路由：焦点组件先消费，未消费则冒泡给根组件。 */
  handleInput(event: KeyEvent): boolean {
    if (this.focused?.onKey?.(event)) {
      return true;
    }
    return this.root.onKey?.(event) ?? false;
  }

  /** 当前帧：有 overlay 时浮层替换整棵树的渲染（PI 同款锚定策略的教学简化）。 */
  renderFrame(): string {
    const tree = this.overlayStack[this.overlayStack.length - 1] ?? this.root;
    return this.renderer.frame(tree, this.context);
  }

  mount(): boolean {
    const entered = this.terminal.enterRawMode();
    this.mounted = true;
    return entered;
  }

  unmount(): void {
    if (!this.mounted) {
      return;
    }
    this.terminal.exitRawMode();
    this.mounted = false;
  }

  /** 会话包裹：组件处理抛错时终端也必须退出 raw mode，不能把用户终端留在半开状态。 */
  async withSession(session: () => Promise<void>): Promise<void> {
    this.mount();
    try {
      await session();
    } finally {
      this.unmount();
    }
  }
}
