import { describe, expect, it } from "vitest";
import {
  DEFAULT_KEYBINDINGS,
  KeybindingRegistry,
  StdinBuffer,
  Terminal,
  parseKeypress,
  type KeyEvent,
  type TerminalStream,
} from "../src/tui/index.ts";

function collectBuffer(): {
  buffer: StdinBuffer;
  sequences: string[];
  pastes: string[];
} {
  const sequences: string[] = [];
  const pastes: string[] = [];
  const buffer = new StdinBuffer({
    onSequence: (s) => sequences.push(s),
    onPaste: (p) => pastes.push(p),
  });
  return { buffer, sequences, pastes };
}

describe("parseKeypress (D76)", () => {
  it("parses control keys and printable characters", () => {
    expect(parseKeypress("\x03").keyId).toBe("ctrl+c");
    expect(parseKeypress("\x04").keyId).toBe("ctrl+d");
    expect(parseKeypress("\r").keyId).toBe("enter");
    expect(parseKeypress("\t").keyId).toBe("tab");
    expect(parseKeypress("\x7f").keyId).toBe("backspace");
    expect(parseKeypress("\x1b").keyId).toBe("escape");
    const printable = parseKeypress("a");
    expect(printable.keyId).toBe("a");
    expect(printable.text).toBe("a");
  });

  it("parses arrow keys in both CSI and SS3 encodings", () => {
    expect(parseKeypress("\x1b[A").keyId).toBe("up");
    expect(parseKeypress("\x1b[B").keyId).toBe("down");
    expect(parseKeypress("\x1b[C").keyId).toBe("right");
    expect(parseKeypress("\x1b[D").keyId).toBe("left");
    // 部分终端（应用光标模式）发 SS3
    expect(parseKeypress("\x1bOA").keyId).toBe("up");
    expect(parseKeypress("\x1bOD").keyId).toBe("left");
  });

  it("parses alt combinations and ctrl letter range", () => {
    const alt = parseKeypress("\x1bb");
    expect(alt.keyId).toBe("alt+b");
    expect(alt.alt).toBe(true);
    const ctrlG = parseKeypress("\x07");
    expect(ctrlG.keyId).toBe("ctrl+g");
    expect(ctrlG.ctrl).toBe(true);
  });

  it("handles multibyte printable characters and marks unknown escapes", () => {
    const chinese = parseKeypress("中");
    expect(chinese.text).toBe("中");
    expect(chinese.keyId).toBe("中");
    expect(parseKeypress("\x1b[999z").keyId).toBe("unknown");
  });
});

describe("StdinBuffer partial chunks (D76)", () => {
  it("reassembles an escape sequence split across three data events", () => {
    const { buffer, sequences } = collectBuffer();
    buffer.process("\x1b");
    expect(sequences).toEqual([]);
    expect(buffer.pendingBytes).toBe(1);
    buffer.process("[");
    expect(sequences).toEqual([]);
    buffer.process("A");
    expect(sequences).toEqual(["\x1b[A"]);
    expect(buffer.pendingBytes).toBe(0);
  });

  it("emits plain keys before and after a partial escape", () => {
    const { buffer, sequences } = collectBuffer();
    buffer.process("ab\x1b");
    buffer.process("[Cc");
    expect(sequences).toEqual(["a", "b", "\x1b[C", "c"]);
  });

  it("recognizes ctrl+c from a raw byte stream fixture", () => {
    const events: KeyEvent[] = [];
    const buffer = new StdinBuffer({
      onSequence: (s) => events.push(parseKeypress(s)),
      onPaste: () => {},
    });
    buffer.process("\x03");
    expect(events).toHaveLength(1);
    expect(events[0]?.keyId).toBe("ctrl+c");
    expect(events[0]?.ctrl).toBe(true);
  });

  it("flushes incomplete sequences on demand", () => {
    const { buffer, sequences } = collectBuffer();
    buffer.process("x\x1b");
    const flushed = buffer.flush();
    expect(flushed).toEqual(["\x1b"]);
    expect(sequences).toEqual(["x"]);
    expect(buffer.pendingBytes).toBe(0);
  });
});

describe("bracketed paste (D76)", () => {
  it("delimits paste content and keeps surrounding keystrokes", () => {
    const { buffer, sequences, pastes } = collectBuffer();
    buffer.process(`a\x1b[200~line1\nline2\x1b[201~b`);
    expect(pastes).toEqual(["line1\nline2"]);
    expect(sequences).toEqual(["a", "b"]);
    expect(buffer.isPasteMode).toBe(false);
  });

  it("reassembles paste split across chunks without emitting keys mid-paste", () => {
    const { buffer, sequences, pastes } = collectBuffer();
    buffer.process("\x1b[200~hello ");
    expect(buffer.isPasteMode).toBe(true);
    buffer.process("world\x1b[201");
    buffer.process("~");
    expect(pastes).toEqual(["hello world"]);
    expect(sequences).toEqual([]);
  });
});

describe("keybinding registry (D76)", () => {
  it("matches keys through the table instead of hardcoded comparisons", () => {
    const registry = new KeybindingRegistry();
    expect(registry.matches("tui.input.submit", parseKeypress("\r"))).toBe(true);
    expect(registry.matches("tui.input.submit", parseKeypress("\x03"))).toBe(false);
    expect(registry.matches("tui.input.cancel", parseKeypress("\x03"))).toBe(true);
    expect(registry.matches("tui.editor.cursorLeft", parseKeypress("\x1b[D"))).toBe(true);
    // ctrl+b 是左移的候选键之一
    expect(registry.matches("tui.editor.cursorLeft", parseKeypress("\x02"))).toBe(true);
  });

  it("supports user overrides and reverse lookup", () => {
    const registry = new KeybindingRegistry({ "tui.input.submit": ["ctrl+j"] });
    expect(registry.matches("tui.input.submit", parseKeypress("\r"))).toBe(false);
    expect(registry.matches("tui.input.submit", parseKeypress("\x0a"))).toBe(true);
    // 未覆盖的 action 回落默认表
    expect(registry.keysFor("tui.input.tab")).toEqual(DEFAULT_KEYBINDINGS["tui.input.tab"].defaultKeys);
    const actions = registry.actionsFor(parseKeypress("\r"));
    expect(actions).toContain("tui.select.confirm");
    expect(actions).not.toContain("tui.input.submit");
  });
});

class FakeStream implements TerminalStream {
  isTTY = true;
  rawMode: boolean | null = null;
  readonly written: string[] = [];
  private listener: ((chunk: string | Buffer) => void) | null = null;

  setRawMode(enable: boolean): void {
    this.rawMode = enable;
  }

  private resizeListener: (() => void) | null = null;

  on(event: "data" | "resize", listener: (chunk?: string | Buffer) => void): void {
    if (event === "data") {
      this.listener = listener;
    } else if (event === "resize") {
      this.resizeListener = listener;
    }
  }

  emitResize(): void {
    this.resizeListener?.();
  }

  write(data: string): void {
    this.written.push(data);
  }

  emit(chunk: string): void {
    this.listener?.(chunk);
  }
}

describe("Terminal raw mode lifecycle (D76)", () => {
  it("enters raw mode, enables paste markers and restores state on exit", () => {
    const stdin = new FakeStream();
    const stdout = new FakeStream();
    const keys: KeyEvent[] = [];
    const terminal = new Terminal(stdin, stdout, {
      onKey: (event) => keys.push(event),
      onPaste: () => {},
    });

    expect(terminal.enterRawMode()).toBe(true);
    expect(stdin.rawMode).toBe(true);
    expect(stdout.written).toContain("\x1b[?2004h");
    expect(terminal.isActive).toBe(true);

    stdin.emit("\x1b[A");
    stdin.emit("\x03");
    expect(keys.map((k) => k.keyId)).toEqual(["up", "ctrl+c"]);

    terminal.exitRawMode();
    expect(stdout.written).toContain("\x1b[?2004l");
    expect(stdin.rawMode).toBe(false);
    expect(terminal.isActive).toBe(false);
  });

  it("exit is idempotent and enter returns the same active state", () => {
    const stdin = new FakeStream();
    const stdout = new FakeStream();
    const terminal = new Terminal(stdin, stdout, { onKey: () => {}, onPaste: () => {} });
    terminal.enterRawMode();
    terminal.exitRawMode();
    terminal.exitRawMode();
    expect(stdout.written.filter((s) => s === "\x1b[?2004l")).toHaveLength(1);
    expect(terminal.enterRawMode()).toBe(true);
  });

  it("withRawMode restores the terminal even when the session throws", async () => {
    const stdin = new FakeStream();
    const stdout = new FakeStream();
    const terminal = new Terminal(stdin, stdout, { onKey: () => {}, onPaste: () => {} });
    await expect(
      terminal.withRawMode(async () => {
        throw new Error("session boom");
      }),
    ).rejects.toThrow("session boom");
    expect(terminal.isActive).toBe(false);
    expect(stdin.rawMode).toBe(false);
    expect(stdout.written).toContain("\x1b[?2004l");
  });

  it("degrades gracefully on non-TTY streams instead of throwing", () => {
    const pipedStdin: TerminalStream = {
      isTTY: false,
      on: () => {},
      write: () => {},
    };
    const pipedStdout = new FakeStream();
    const terminal = new Terminal(pipedStdin, pipedStdout, {
      onKey: () => {},
      onPaste: () => {},
    });
    expect(terminal.enterRawMode()).toBe(false);
    expect(terminal.isActive).toBe(false);
    // 非 TTY 下 exit 无副作用、不报错
    terminal.exitRawMode();
  });
});
