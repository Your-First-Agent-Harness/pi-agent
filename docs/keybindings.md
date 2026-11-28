# 键位文档

教学 TUI 的全部按键经 `StdinBuffer → parseKeypress → KeybindingRegistry` 三层处理，
组件**只允许引用 action 名**（`KeybindingAction`），不允许硬编码 KeyId 比较。
自定义键位通过 `new KeybindingRegistry(config)` 覆盖默认表，未覆盖的 action 回落默认值。

## KeyId 格式

`modifier+key`，当前支持的修饰键为 `ctrl`、`alt`：

- 字母：`a-z`；可打印字符以自身为 KeyId（如 `a`、`中`）
- 控制键：`enter`、`tab`、`space`、`backspace`、`escape`、`ctrl+c`、`ctrl+d`
- 方向键：`up` / `down` / `left` / `right`（同时识别 CSI `ESC[A-D` 与 SS3 `ESC O A-D` 两种终端编码）
- 组合：`ctrl+a`–`ctrl+z`（0x01–0x1a）、`alt+<字母>`
- 未识别序列：`unknown`，组件应忽略而非当文本插入

## 默认 action 绑定（DEFAULT_KEYBINDINGS）

| Action | 默认 KeyId | 说明 |
|---|---|---|
| `tui.input.submit` | `enter` | 提交当前输入 |
| `tui.input.newLine` | `alt+enter` | 插入换行而不提交 |
| `tui.input.cancel` | `ctrl+c`、`escape` | 取消/中断当前操作 |
| `tui.input.tab` | `tab` | 补全或缩进 |
| `tui.editor.cursorUp` | `up` | 光标上移 |
| `tui.editor.cursorDown` | `down` | 光标下移 |
| `tui.editor.cursorLeft` | `left`、`ctrl+b` | 光标左移（按码点，不吃半个汉字） |
| `tui.editor.cursorRight` | `right`、`ctrl+f` | 光标右移 |
| `tui.editor.deleteBackward` | `backspace` | 向后删除字符/合并行 |
| `tui.select.confirm` | `enter`、`ctrl+d` | 确认选择 |

## Editor 内置按键（Editor.onKey）

| KeyId | 行为 |
|---|---|
| 可打印字符 | 在光标处插入，光标按码点后移 |
| `enter` | 拆分为两行，光标到新行行首 |
| `backspace` | 行内删前一码点；行首则与上一行合并 |
| `up` / `down` | 行间移动，列号钳制在新行长度内 |
| `left` / `right` | 行内移动；到行首/尾后跨行 |
| `ctrl+z` | 撤销（UndoStack clone-on-push 快照） |
| `ctrl+y` | 重做；新编辑发生后 redo 历史清空 |

## 滚动（ScrollView.onKey）

| KeyId | 行为 |
|---|---|
| `up` / `down` | 上下滚动一行 |
| `pageUp` / `pageDown` | 上下滚动一整个视口高度 |

## 粘贴与终端行为

- bracketed paste：终端开启 `ESC[?2004h` 后，粘贴内容包在
  `ESC[200~ … ESC[201~` 之间，StdinBuffer 将其整体作为一次 `onPaste` 发出，
  粘贴期间**不产生任何按键事件**，可跨任意数量的 chunk 到达
- raw mode：`Terminal.enterRawMode()` 进入、`exitRawMode()` 恢复；
  非 TTY 流（管道/CI）进入失败返回 `false`，调用方降级为行缓冲
- resize：终端尺寸变化触发 `resize` 事件，`Tui.handleResize` 更新渲染上下文并
  作废差分缓存，下一帧强制全量重绘，避免旧宽度行缓冲留下残影

## 与 PI 的范围差异

PI 的完整键位表（`packages/tui/src/keybindings.ts`）含词级移动、kill-ring、
fzf 选择列表等数十个 action 与 Kitty 键盘协议；教学版只实现上述子集，
新增 action 的唯一入口是扩展 `KeybindingAction` 联合类型与默认表。
