/**
 * D79：通用撤销栈，clone-on-push 语义。
 *
 * PI 源码对照：packages/tui/src/undo-stack.ts。
 * 入栈的是状态的深拷贝快照，后续对原状态的修改不会污染历史；
 * pop 直接返回快照本身（已经是脱离引用的独立对象），不再二次克隆。
 */

export class UndoStack<S> {
  private stack: S[] = [];

  push(state: S): void {
    this.stack.push(structuredClone(state));
  }

  pop(): S | undefined {
    return this.stack.pop();
  }

  clear(): void {
    this.stack.length = 0;
  }

  get length(): number {
    return this.stack.length;
  }
}
