/**
 * D76：按键解析——把 stdin 字节序列翻译成结构化 KeyEvent。
 *
 * PI 源码对照：packages/tui/src/keys.ts（1401 行全量键盘表的教学精简版）。
 * 只覆盖教学 TUI 需要的子集：可打印字符（含 UTF-8 多字节）、回车/Tab/退格/
 * Esc、ctrl+c/ctrl+d、四个方向键（CSI 与 SS3 两种终端编码）。
 * 纯函数、零 I/O，字节流夹具即可驱动全部测试。
 */

export interface KeyEvent {
  /** 规范化按键 id，如 "a"、"enter"、"up"、"ctrl+c"；keybindings 表只认这个字段。 */
  keyId: string;
  /** 原始字节序列，调试与未识别序列回显用。 */
  raw: string;
  /** 可打印字符的文本内容；控制键为 undefined。 */
  text?: string;
  ctrl: boolean;
  alt: boolean;
}

const CTRL_LETTER_OFFSET = 96;

const CSI_ARROWS: Record<string, string> = {
  A: "up",
  B: "down",
  C: "right",
  D: "left",
  H: "home",
  F: "end",
};

const SS3_ARROWS: Record<string, string> = CSI_ARROWS;

/** 单字节控制字符的固定映射（PI 同款命名）。 */
const CONTROL_KEYS: Record<number, string> = {
  0x03: "ctrl+c",
  0x04: "ctrl+d",
  0x09: "tab",
  0x0d: "enter",
  0x7f: "backspace",
  0x08: "backspace",
  0x1b: "escape",
  0x20: "space",
};

function keyEvent(
  keyId: string,
  raw: string,
  modifiers: { ctrl?: boolean; alt?: boolean; text?: string } = {},
): KeyEvent {
  return {
    keyId,
    raw,
    ...(modifiers.text !== undefined ? { text: modifiers.text } : {}),
    ctrl: modifiers.ctrl ?? false,
    alt: modifiers.alt ?? false,
  };
}

/**
 * 解析一个完整序列（StdinBuffer 保证传入的要么是单字符、要么是完整转义序列）。
 * 未识别的转义序列返回 keyId="unknown"，由调用方决定忽略还是报错。
 */
export function parseKeypress(sequence: string): KeyEvent {
  if (sequence.length === 0) {
    throw new Error("parseKeypress: empty sequence");
  }

  // CSI：ESC [ 终结字节；SS3：ESC O 终结字节
  if (sequence.startsWith("\x1b[") && sequence.length >= 3) {
    const finalByte = sequence[sequence.length - 1]!;
    const name = CSI_ARROWS[finalByte];
    if (name) {
      return keyEvent(name, sequence);
    }
    return keyEvent("unknown", sequence);
  }
  if (sequence.startsWith("\x1bO") && sequence.length === 3) {
    const name = SS3_ARROWS[sequence[2]!];
    if (name) {
      return keyEvent(name, sequence);
    }
    return keyEvent("unknown", sequence);
  }

  // Meta/Alt：ESC 后跟单个可打印字符
  if (sequence.startsWith("\x1b") && sequence.length === 2) {
    const char = sequence[1]!;
    const code = char.charCodeAt(0);
    if (code >= 0x61 && code <= 0x7a) {
      return keyEvent(`alt+${char}`, sequence, { alt: true, text: char });
    }
    return keyEvent("unknown", sequence);
  }

  // 单字节控制字符
  if (sequence.length === 1) {
    const code = sequence.charCodeAt(0);
    const named = CONTROL_KEYS[code];
    if (named) {
      return keyEvent(named, sequence, {
        ctrl: named.startsWith("ctrl+"),
        ...(named === "space" ? { text: " " } : {}),
      });
    }
    // ctrl+a..ctrl+z（0x01..0x1a，排除已命名的 c/d）
    if (code >= 0x01 && code <= 0x1a) {
      const letter = String.fromCharCode(code + CTRL_LETTER_OFFSET);
      return keyEvent(`ctrl+${letter}`, sequence, { ctrl: true });
    }
    // 可打印 ASCII 与 UTF-8 多字节字符（buffer 按字符喂入，整字符到达）
    if (code >= 0x20) {
      return keyEvent(sequence, sequence, { text: sequence });
    }
    return keyEvent("unknown", sequence);
  }

  // 多字符且非转义：粘贴/多字节文本路径不在本函数处理，防御性返回 unknown
  return keyEvent("unknown", sequence);
}
