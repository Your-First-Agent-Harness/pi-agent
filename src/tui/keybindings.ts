/**
 * D76：keybindings 注册表。
 *
 * PI 源码对照：packages/tui/src/keybindings.ts（Keybindings 接口 + TUI_KEYBINDINGS 默认表）。
 * 规则（任务卡：禁硬编码，走 keybindings 表）：
 * - 组件只允许引用 action 名（如 "tui.input.submit"），不允许直接比较 keyId
 * - 每个 action 声明默认按键，用户配置可覆盖；一个按键可对应多个候选 id
 * - 匹配是纯函数，表与配置都可在测试里替换
 */

import type { KeyEvent } from "./keys.ts";

/** 教学 TUI 的 action 集合；后续天数（组件/Editor）只增不改语义。 */
export type KeybindingAction =
  | "tui.input.submit"
  | "tui.input.newLine"
  | "tui.input.cancel"
  | "tui.input.tab"
  | "tui.editor.cursorUp"
  | "tui.editor.cursorDown"
  | "tui.editor.cursorLeft"
  | "tui.editor.cursorRight"
  | "tui.editor.deleteBackward"
  | "tui.select.confirm";

export interface KeybindingDefinition {
  defaultKeys: string[];
  description: string;
}

/** 默认表：action → 候选 KeyId 列表。 */
export const DEFAULT_KEYBINDINGS: Record<KeybindingAction, KeybindingDefinition> = {
  "tui.input.submit": { defaultKeys: ["enter"], description: "提交当前输入" },
  "tui.input.newLine": { defaultKeys: ["alt+enter"], description: "插入换行而不提交" },
  "tui.input.cancel": { defaultKeys: ["ctrl+c", "escape"], description: "取消/中断当前操作" },
  "tui.input.tab": { defaultKeys: ["tab"], description: "补全或缩进" },
  "tui.editor.cursorUp": { defaultKeys: ["up"], description: "光标上移" },
  "tui.editor.cursorDown": { defaultKeys: ["down"], description: "光标下移" },
  "tui.editor.cursorLeft": { defaultKeys: ["left", "ctrl+b"], description: "光标左移" },
  "tui.editor.cursorRight": { defaultKeys: ["right", "ctrl+f"], description: "光标右移" },
  "tui.editor.deleteBackward": { defaultKeys: ["backspace"], description: "向后删除字符" },
  "tui.select.confirm": { defaultKeys: ["enter", "ctrl+d"], description: "确认选择" },
};

/** 用户配置：只给需要覆盖的 action，缺省回落到默认表。 */
export type KeybindingConfig = Partial<Record<KeybindingAction, string[]>>;

export class KeybindingRegistry {
  private readonly table: Record<string, string[]>;

  constructor(config: KeybindingConfig = {}) {
    this.table = {};
    for (const [action, definition] of Object.entries(DEFAULT_KEYBINDINGS)) {
      this.table[action] = config[action as KeybindingAction] ?? definition.defaultKeys;
    }
  }

  /** 该 action 当前绑定的全部 KeyId（防御拷贝）。 */
  keysFor(action: KeybindingAction): string[] {
    return [...(this.table[action] ?? [])];
  }

  /** 按键是否命中指定 action；组件只能通过本方法判断，不允许手写 keyId 比较。 */
  matches(action: KeybindingAction, event: KeyEvent): boolean {
    return this.keysFor(action).includes(event.keyId);
  }

  /** 反查按键命中的全部 action（一个 KeyId 可被多个 action 绑定）。 */
  actionsFor(event: KeyEvent): KeybindingAction[] {
    return Object.entries(this.table)
      .filter(([, keys]) => keys.includes(event.keyId))
      .map(([action]) => action as KeybindingAction);
  }
}
