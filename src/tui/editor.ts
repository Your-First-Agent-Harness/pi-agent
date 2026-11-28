/**
 * D79：Editor——最复杂的输入组件。
 *
 * PI 源码对照：packages/tui/src/editor-component.ts、undo-stack.ts。
 * 教学版能力：多行文本缓冲、字符光标（按码点移动，不吃半个汉字）、
 * 回车拆行、退格合并行、方向键钳制、撤销/重做（clone-on-push 快照）。
 * 每次修改前压入 undo 栈并清空 redo 栈；渲染在焦点态插入光标标记。
 */

import type { KeyEvent } from "./keys.ts";
import type { RenderContext, TuiComponent } from "./component.ts";
import { clipToWidth } from "./component.ts";
import { UndoStack } from "./undo-stack.ts";

interface EditorSnapshot {
  lines: string[];
  cursor: { row: number; col: number };
}

const CURSOR_MARKER = "▏";

export class Editor implements TuiComponent {
  focused = false;
  private lines: string[] = [""];
  private cursor = { row: 0, col: 0 };
  private readonly undoStack = new UndoStack<EditorSnapshot>();
  private readonly redoStack = new UndoStack<EditorSnapshot>();

  constructor(readonly id: string, initial = "") {
    if (initial.length > 0) {
      this.lines = initial.split("\n");
      this.cursor = { row: this.lines.length - 1, col: this.lineLength(this.lines.length - 1) };
    }
  }

  get text(): string {
    return this.lines.join("\n");
  }

  get cursorPosition(): { row: number; col: number } {
    return { ...this.cursor };
  }

  get undoDepth(): number {
    return this.undoStack.length;
  }

  // -- 编辑操作 -------------------------------------------------------------

  insertText(text: string): void {
    this.snapshot();
    const line = this.lines[this.cursor.row]!;
    const chars = Array.from(line);
    chars.splice(this.cursor.col, 0, text);
    this.lines[this.cursor.row] = chars.join("");
    this.cursor.col += Array.from(text).length;
  }

  newline(): void {
    this.snapshot();
    const line = this.lines[this.cursor.row]!;
    const chars = Array.from(line);
    const before = chars.slice(0, this.cursor.col).join("");
    const after = chars.slice(this.cursor.col).join("");
    this.lines.splice(this.cursor.row, 1, before, after);
    this.cursor.row += 1;
    this.cursor.col = 0;
  }

  backspace(): void {
    this.snapshot();
    if (this.cursor.col > 0) {
      const chars = Array.from(this.lines[this.cursor.row]!);
      chars.splice(this.cursor.col - 1, 1);
      this.lines[this.cursor.row] = chars.join("");
      this.cursor.col -= 1;
      return;
    }
    if (this.cursor.row > 0) {
      const previous = this.lines[this.cursor.row - 1]!;
      const merged = previous + this.lines[this.cursor.row]!;
      this.lines.splice(this.cursor.row - 1, 2, merged);
      this.cursor.row -= 1;
      this.cursor.col = Array.from(previous).length;
    }
  }

  moveLeft(): void {
    if (this.cursor.col > 0) {
      this.cursor.col -= 1;
    } else if (this.cursor.row > 0) {
      this.cursor.row -= 1;
      this.cursor.col = this.lineLength(this.cursor.row);
    }
  }

  moveRight(): void {
    if (this.cursor.col < this.lineLength(this.cursor.row)) {
      this.cursor.col += 1;
    } else if (this.cursor.row < this.lines.length - 1) {
      this.cursor.row += 1;
      this.cursor.col = 0;
    }
  }

  moveUp(): void {
    if (this.cursor.row > 0) {
      this.cursor.row -= 1;
      this.clampColumn();
    }
  }

  moveDown(): void {
    if (this.cursor.row < this.lines.length - 1) {
      this.cursor.row += 1;
      this.clampColumn();
    }
  }

  undo(): boolean {
    const previous = this.undoStack.pop();
    if (!previous) {
      return false;
    }
    this.redoStack.push(this.currentSnapshot());
    this.restore(previous);
    return true;
  }

  redo(): boolean {
    const next = this.redoStack.pop();
    if (!next) {
      return false;
    }
    this.undoStack.push(this.currentSnapshot());
    this.restore(next);
    return true;
  }

  // -- 组件契约 -------------------------------------------------------------

  onKey(event: KeyEvent): boolean {
    switch (event.keyId) {
      case "left":
      case "ctrl+b":
        this.moveLeft();
        return true;
      case "right":
      case "ctrl+f":
        this.moveRight();
        return true;
      case "up":
        this.moveUp();
        return true;
      case "down":
        this.moveDown();
        return true;
      case "enter":
        this.newline();
        return true;
      case "backspace":
        this.backspace();
        return true;
      case "ctrl+z":
        this.undo();
        return true;
      case "ctrl+y":
        this.redo();
        return true;
      default:
        if (event.text !== undefined && event.text.length > 0 && event.text !== "\n") {
          this.insertText(event.text);
          return true;
        }
        return false;
    }
  }

  render(ctx: RenderContext): string[] {
    return this.lines.map((line, row) => {
      if (!this.focused || row !== this.cursor.row) {
        return clipToWidth(line, ctx.width);
      }
      const chars = Array.from(line);
      const withCursor = [...chars.slice(0, this.cursor.col), CURSOR_MARKER, ...chars.slice(this.cursor.col)].join("");
      return clipToWidth(withCursor, ctx.width);
    });
  }

  // -- 内部工具 -------------------------------------------------------------

  private lineLength(row: number): number {
    return Array.from(this.lines[row] ?? "").length;
  }

  private clampColumn(): void {
    this.cursor.col = Math.min(this.cursor.col, this.lineLength(this.cursor.row));
  }

  private snapshot(): void {
    this.undoStack.push(this.currentSnapshot());
    this.redoStack.clear();
  }

  private currentSnapshot(): EditorSnapshot {
    return { lines: [...this.lines], cursor: { ...this.cursor } };
  }

  private restore(snapshot: EditorSnapshot): void {
    this.lines = [...snapshot.lines];
    this.cursor = { ...snapshot.cursor };
  }
}
