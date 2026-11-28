import { describe, expect, it } from "vitest";
import {
  AltScreenRenderer,
  Box,
  DiffRenderer,
  HStack,
  MainScreenRenderer,
  Text,
  Tui,
  VStack,
  innerBuffer,
  renderLines,
  type RenderContext,
  type TuiComponent,
} from "../src/tui/index.ts";
import { Terminal, type TerminalStream, type KeyEvent } from "../src/tui/index.ts";

const CTX: RenderContext = { width: 20, height: 10 };

function buildTree(): TuiComponent {
  const stack = new VStack("root");
  stack.addChild(new Text("title", "hello world"));
  const row = new HStack("row");
  row.addChild(new Text("left", "L"), 1);
  row.addChild(new Text("right", "R"), 3);
  stack.addChild(row);
  stack.addChild(new Box("box", "Panel", new Text("inner", "content")));
  return stack;
}

class FakeStream implements TerminalStream {
  isTTY = true;
  columns = 20;
  rows = 10;
  rawMode: boolean | null = null;
  readonly written: string[] = [];
  private listener: ((chunk: string | Buffer) => void) | null = null;
  private resizeListener: (() => void) | null = null;

  setRawMode(enable: boolean): void {
    this.rawMode = enable;
  }

  on(event: "data" | "resize", listener: (chunk?: string | Buffer) => void): void {
    if (event === "data") {
      this.listener = listener;
    } else if (event === "resize") {
      this.resizeListener = listener;
    }
  }

  write(data: string): void {
    this.written.push(data);
  }

  emit(chunk: string): void {
    this.listener?.(chunk);
  }

  resize(columns: number, rows: number): void {
    this.columns = columns;
    this.rows = rows;
    this.resizeListener?.();
  }
}

function makeTerminal(): { terminal: Terminal; stdin: FakeStream; stdout: FakeStream } {
  const stdin = new FakeStream();
  const stdout = new FakeStream();
  const terminal = new Terminal(stdin, stdout, { onKey: () => {}, onPaste: () => {} });
  return { terminal, stdin, stdout };
}

describe("component rendering (D77)", () => {
  it("renders Text with width padding and clips overflow", () => {
    const lines = new Text("t", "abcdef").render({ width: 4, height: 10 });
    expect(lines).toEqual(["abc…"]);
    expect(Array.from(lines[0]!).length).toBe(4);
    expect(new Text("s", "ab").render({ width: 6, height: 10 })).toEqual(["ab    "]);
  });

  it("stacks children vertically and splits HStack widths by weight", () => {
    const tree = buildTree();
    const lines = renderLines(tree, CTX);
    expect(lines[0]).toBe("hello world".padEnd(20, " "));
    // 权重 1:3 → 5 列与 15 列
    expect(lines[1]).toBe(`${"L".padEnd(5)}${"R".padEnd(15)}`);
    // Box 边框
    expect(lines[2]?.startsWith("┌ Panel")).toBe(true);
    expect(lines[2]?.endsWith("┐")).toBe(true);
    expect(lines[3]).toBe(`│${"content".padEnd(18)}│`);
    expect(lines[4]).toBe(`└${"─".repeat(18)}┘`);
  });
});

describe("dual renderer snapshot parity (D77)", () => {
  it("produces identical inner buffers for main and alternate renderers", () => {
    const tree = buildTree();
    const main = new MainScreenRenderer();
    const alt = new AltScreenRenderer();

    const mainFrame = main.frame(tree, CTX);
    const altFrame = alt.frame(tree, CTX);

    expect(innerBuffer(mainFrame, "main")).toBe(innerBuffer(altFrame, "alternate"));
    // 差异仅在备用屏外壳序列
    expect(altFrame).toContain("\x1b[?1049h");
    expect(altFrame).toContain("\x1b[?1049l");
    expect(altFrame).toContain("\x1b[2J");
    expect(mainFrame).not.toContain("\x1b[?1049h");
  });

  it("respects the height budget when rendering", () => {
    const stack = new VStack("many");
    for (let i = 0; i < 20; i += 1) {
      stack.addChild(new Text(`t${i}`, `line-${i}`));
    }
    const lines = renderLines(stack, { width: 10, height: 3 });
    expect(lines).toHaveLength(3);
    expect(lines[0]).toContain("line-0");
  });
});

describe("TUI focus, overlay and input routing (D77)", () => {
  it("routes key events to the focused component and bubbles otherwise", () => {
    const root = new VStack("root");
    const seen: string[] = [];
    const consumer: TuiComponent = {
      id: "consumer",
      focused: false,
      render: () => ["consumer"],
      onKey: (event: KeyEvent) => {
        seen.push(event.keyId);
        return true;
      },
    };
    root.addChild(consumer);
    const { terminal } = makeTerminal();
    const tui = new Tui(root, terminal, new MainScreenRenderer(), CTX);

    tui.focus(consumer);
    expect(tui.handleInput({ keyId: "enter", raw: "\r", ctrl: false, alt: false })).toBe(true);
    expect(seen).toEqual(["enter"]);

    tui.blur();
    const bubbled = tui.handleInput({ keyId: "escape", raw: "\x1b", ctrl: false, alt: false });
    // VStack 无焦点子组件时无人消费
    expect(bubbled).toBe(false);
  });

  it("renders overlay content on top and restores the tree when closed", () => {
    const root = new VStack("root");
    root.addChild(new Text("base", "base content"));
    const overlay = new Text("modal", "modal text");
    const { terminal } = makeTerminal();
    const tui = new Tui(root, terminal, new MainScreenRenderer(), CTX);

    const close = tui.showOverlay(overlay);
    expect(tui.overlayCount).toBe(1);
    expect(tui.focusedComponent).toBe(overlay);
    expect(tui.renderFrame()).toContain("modal text");
    expect(tui.renderFrame()).not.toContain("base content");

    close();
    expect(tui.overlayCount).toBe(0);
    expect(tui.renderFrame()).toContain("base content");
  });

  it("restores the terminal when the session throws", async () => {
    const root = new VStack("root");
    const { terminal, stdin, stdout } = makeTerminal();
    const tui = new Tui(root, terminal, new AltScreenRenderer(), CTX);

    await expect(
      tui.withSession(async () => {
        expect(tui.isMounted).toBe(true);
        expect(stdin.rawMode).toBe(true);
        throw new Error("component failure");
      }),
    ).rejects.toThrow("component failure");

    expect(tui.isMounted).toBe(false);
    expect(stdin.rawMode).toBe(false);
    expect(stdout.written).toContain("\x1b[?2004l");
  });

  it("D80: resize updates the context and forces a full redraw on the next frame", () => {
    const root = new VStack("root");
    root.addChild(new Text("base", "resize me"));
    const { terminal, stdin } = makeTerminal();
    const diff = new DiffRenderer();
    const tui = new Tui(root, terminal, new MainScreenRenderer(), CTX, diff);

    const first = tui.present();
    expect(first.fullRedraw).toBe(true);
    const second = tui.present();
    expect(second.fullRedraw).toBe(false);
    expect(second.output).toBe("");

    const unbind = tui.bindResize();
    stdin.resize(40, 12);
    unbind();
    expect(tui.renderContext).toEqual({ width: 40, height: 12 });
    const afterResize = tui.present();
    expect(afterResize.fullRedraw).toBe(true);
  });

  it("D80: reports terminal size with default fallback", () => {
    const { terminal, stdin } = makeTerminal();
    expect(terminal.size).toEqual({ columns: 20, rows: 10 });
    stdin.resize(100, 40);
    expect(terminal.size).toEqual({ columns: 100, rows: 40 });
  });

  it("unmount is idempotent", () => {
    const root = new VStack("root");
    const { terminal, stdout } = makeTerminal();
    const tui = new Tui(root, terminal, new MainScreenRenderer(), CTX);
    tui.mount();
    tui.unmount();
    tui.unmount();
    const disableWrites = stdout.written.filter((s) => s === "\x1b[?2004l");
    expect(disableWrites).toHaveLength(1);
  });
});
