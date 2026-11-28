import { describe, expect, it } from "vitest";
import {
  Editor,
  Loader,
  Markdown,
  ScrollView,
  Text,
  UndoStack,
  renderMarkdown,
} from "../src/tui/index.ts";
import type { KeyEvent } from "../src/tui/index.ts";

function key(keyId: string, text?: string): KeyEvent {
  return { keyId, raw: keyId, ctrl: keyId.startsWith("ctrl+"), alt: false, ...(text ? { text } : {}) };
}

describe("UndoStack clone-on-push (D79)", () => {
  it("keeps snapshots independent of later mutations", () => {
    const stack = new UndoStack<{ value: number }>();
    const state = { value: 1 };
    stack.push(state);
    state.value = 2;
    expect(stack.pop()).toEqual({ value: 1 });
    expect(stack.length).toBe(0);
  });
});

describe("ScrollView (D79)", () => {
  it("renders a fixed-height window and reacts to arrow scrolling", () => {
    const content = new Text(
      "lines",
      Array.from({ length: 6 }, (_, i) => `line-${i}`).join("\n"),
    );
    const view = new ScrollView("sv", content, 3);
    const first = view.render({ width: 12, height: 3 });
    expect(first.map((line) => line.slice(0, -1).trimEnd())).toEqual(["line-0", "line-1", "line-2"]);

    expect(view.onKey(key("down"))).toBe(true);
    expect(view.onKey(key("pageDown"))).toBe(true);
    // 去掉右侧滚动条列再比对正文
    const scrolled = view.render({ width: 12, height: 3 }).map((line) => line.slice(0, -1).trimEnd());
    expect(scrolled[0]).toBe("line-3");
    // 滚动条提示列存在
    expect(first.some((line) => line.endsWith("↑") || line.endsWith("↓"))).toBe(true);
  });
});

describe("Loader (D79)", () => {
  it("cycles deterministic frames without timers", () => {
    const loader = new Loader("load", "working");
    expect(loader.render({ width: 20, height: 1 })[0]).toBe("⠋ working");
    loader.advance();
    expect(loader.render({ width: 20, height: 1 })[0]).toBe("⠙ working");
    loader.setTick(10);
    expect(loader.render({ width: 20, height: 1 })[0]).toBe("⠋ working");
  });
});

describe("Markdown simplified rendering (D79)", () => {
  it("renders headings, bullets and inline marks", () => {
    const lines = renderMarkdown("# Title\n## Section\n- **bold** item\n- `code` item\nplain");
    expect(lines).toEqual([
      "# Title",
      "## Section",
      "• <bold>bold</bold> item",
      "• <code>code</code> item",
      "plain",
    ]);
  });

  it("keeps unknown syntax as plain text and clips width", () => {
    const component = new Markdown("md", "| a | b |\nlong line");
    const rendered = component.render({ width: 6, height: 10 });
    expect(rendered[0]).toBe("| a |…");
    // 裁剪规则：保留 width-1 个字符再加省略号
    expect(rendered[1]).toBe("long …");
  });
});

describe("Editor editing fixtures (D79)", () => {
  it("inserts text, moves the cursor and splits lines on enter", () => {
    const editor = new Editor("editor");
    editor.focused = true;
    editor.onKey(key("a", "a"));
    editor.onKey(key("b", "b"));
    expect(editor.text).toBe("ab");
    expect(editor.cursorPosition).toEqual({ row: 0, col: 2 });

    editor.onKey(key("left"));
    editor.onKey(key("enter"));
    expect(editor.text).toBe("a\nb");
    expect(editor.cursorPosition).toEqual({ row: 1, col: 0 });
  });

  it("backspace joins lines and moves across line boundaries", () => {
    const editor = new Editor("editor", "foo\nbar");
    editor.focused = true;
    // 光标在第二行行首：退格合并两行
    expect(editor.cursorPosition).toEqual({ row: 1, col: 3 });
    editor.moveLeft();
    editor.moveLeft();
    editor.moveLeft();
    expect(editor.cursorPosition).toEqual({ row: 1, col: 0 });
    editor.onKey(key("backspace"));
    expect(editor.text).toBe("foobar");
    expect(editor.cursorPosition).toEqual({ row: 0, col: 3 });
  });

  it("undo and redo restore snapshots in order", () => {
    const editor = new Editor("editor");
    editor.focused = true;
    editor.onKey(key("x", "x"));
    editor.onKey(key("y", "y"));
    expect(editor.text).toBe("xy");
    expect(editor.undoDepth).toBe(2);

    expect(editor.undo()).toBe(true);
    expect(editor.text).toBe("x");
    expect(editor.undo()).toBe(true);
    expect(editor.text).toBe("");
    expect(editor.undo()).toBe(false);

    expect(editor.redo()).toBe(true);
    expect(editor.text).toBe("x");
  });

  it("clears redo history when a new edit starts", () => {
    const editor = new Editor("editor");
    editor.focused = true;
    editor.onKey(key("x", "x"));
    editor.undo();
    editor.onKey(key("z", "z"));
    expect(editor.redo()).toBe(false);
    expect(editor.text).toBe("z");
  });

  it("moves by code point, not UTF-16 code unit, for multibyte text", () => {
    const editor = new Editor("editor", "中文");
    editor.focused = true;
    expect(editor.cursorPosition).toEqual({ row: 0, col: 2 });
    editor.moveLeft();
    expect(editor.cursorPosition).toEqual({ row: 0, col: 1 });
    // 退格删除光标前一个码点：col 1 前是「中」，留下「文」
    editor.backspace();
    expect(editor.text).toBe("文");
  });

  it("renders the cursor marker only on the focused cursor row", () => {
    const editor = new Editor("editor", "ab\ncd");
    const unfocused = editor.render({ width: 10, height: 10 });
    expect(unfocused.join("\n")).not.toContain("▏");

    editor.focused = true;
    const focused = editor.render({ width: 10, height: 10 });
    // 光标初始在第二行末尾，行内容按宽度补齐
    expect(focused[1]?.trimEnd()).toBe("cd▏");
    expect(focused[0]?.trimEnd()).toBe("ab");
  });
});
