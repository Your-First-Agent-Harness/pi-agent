/**
 * D81 Demo：交互式 mini-pi（headless 驱动，离线零 token，退出码即验收结论）。
 *
 * 运行：npm run demo:d081
 *
 * 真实交互走 stdin 的版本在非 TTY 环境无法演示，因此本脚本用内存假流驱动
 * 同一套 TUI 组件栈，分四幕验证交互链路：
 *   1. 键入问题：KeyEvent 经 Editor.onKey 进入多行缓冲，快照随输入变化
 *   2. 路径自动补全：前缀查询 + Tab 选中首个候选并回填
 *   3. 提交与「流式」回复：FauxProvider 返回完整消息，脚本按块逐帧揭示，
 *      模拟流式输出，断言帧内容单调增长
 *   4. 工具调用折叠：默认单行，toggle 后展开参数与结果
 */

import {
  CompletionModel,
  Editor,
  MainScreenRenderer,
  Text,
  ToolCallView,
  Tui,
  VStack,
  type KeyEvent,
  type TerminalStream,
} from "../src/tui/index.ts";
import { Terminal } from "../src/tui/index.ts";
import { createFauxProvider } from "../src/ai/faux.ts";
import { assistantTextMessage, toolCallBlock, userTextMessage } from "../src/ai/types.ts";

let failures = 0;

function check(label: string, condition: boolean, detail = ""): void {
  console.log(`  ${condition ? "✓" : "✗"} ${label}${detail ? `：${detail}` : ""}`);
  if (!condition) {
    failures += 1;
  }
}

function key(keyId: string, text?: string): KeyEvent {
  return {
    keyId,
    raw: keyId,
    ctrl: keyId.startsWith("ctrl+"),
    alt: false,
    ...(text ? { text } : {}),
  };
}

class MemoryStream implements TerminalStream {
  isTTY = false;
  columns = 40;
  rows = 12;
  readonly written: string[] = [];
  on(): void {
    // headless 驱动不注册真实监听，事件直接发给组件
  }
  write(data: string): void {
    this.written.push(data);
  }
}

const PATHS = [
  "/workspace/src/app.ts",
  "/workspace/src/auth.ts",
  "/workspace/tests/app.test.ts",
];

async function main(): Promise<void> {
  console.log("D81 交互式 mini-pi（headless 驱动）");
  const root = new VStack("root");
  const transcript = new Text("transcript", "");
  const statusLine = new Text("status", "status: ready");
  const editor = new Editor("editor");
  editor.focused = true;
  root.addChild(transcript).addChild(editor).addChild(statusLine);

  const terminal = new Terminal(new MemoryStream(), new MemoryStream(), {
    onKey: () => {},
    onPaste: () => {},
  });
  const tui = new Tui(root, terminal, new MainScreenRenderer(), { width: 40, height: 12 });

  // -- 第一幕：键入问题 -----------------------------------------------------
  console.log("\n第一幕：键入问题");
  for (const char of "修复 app.ts 的类型错误") {
    editor.onKey(key(char, char));
  }
  check("Editor 缓冲记录完整问题", editor.text === "修复 app.ts 的类型错误", editor.text);
  const typedFrame = tui.renderFrame();
  check("帧快照包含输入文本", typedFrame.includes("修复 app.ts"));

  // -- 第二幕：路径自动补全 -------------------------------------------------
  console.log("\n第二幕：路径自动补全");
  const model = new CompletionModel();
  const query = "/workspace/src/a";
  const options = model.update(PATHS, query);
  check("前缀查询返回多个候选", options.length >= 2, `${options.length} 个候选`);
  check("首个候选是前缀命中", options[0]?.match === "prefix");
  // Tab 语义：选中高亮候选，把查询替换为完整路径并插入 Editor
  const selected = model.selected!.value;
  editor.insertText(` ${selected}`);
  check("Tab 回填完整路径", editor.text.includes("/workspace/src/app.ts"));

  // -- 第三幕：提交与流式回复 -----------------------------------------------
  console.log("\n第三幕：提交与流式回复");
  const scripted = assistantTextMessage("", "toolUse");
  scripted.content.push(toolCallBlock("read", { path: selected }));
  scripted.content.push({ type: "text", text: "已定位类型错误，建议收紧接口定义。" });
  const provider = createFauxProvider([scripted]);

  const userMessage = userTextMessage(editor.text);
  const response = await provider.complete([userMessage]);
  check("faux 收到提交的问题", provider.calls[0]?.[0]?.role === "user");

  const fullText = response.content
    .filter((block) => block.type === "text")
    .map((block) => (block.type === "text" ? block.text : ""))
    .join("");
  // 模拟流式：每 4 个字符揭示一帧
  const chunks: string[] = [];
  for (let i = 0; i < fullText.length; i += 4) {
    chunks.push(fullText.slice(0, i + 4));
  }
  let lastLength = -1;
  let monotonic = true;
  for (const chunk of chunks) {
    transcript.setText(`assistant: ${chunk}`);
    const frame = tui.renderFrame();
    if (!frame.includes(chunk) || chunk.length <= lastLength) {
      monotonic = false;
    }
    lastLength = chunk.length;
  }
  check("流式帧单调增长且内容可见", monotonic, `${chunks.length} 帧`);
  check("最终帧包含完整回复", tui.renderFrame().includes("收紧接口定义"));

  // -- 第四幕：工具调用折叠 -------------------------------------------------
  console.log("\n第四幕：工具调用折叠");
  const toolView = new ToolCallView("tool", {
    name: "read",
    args: { path: selected },
    result: "export function add(a: number, b: number) { return a + b; }",
  });
  const collapsed = toolView.render({ width: 40, height: 12 });
  check("折叠态只有一行且带 ▸ 标记", collapsed.length === 1 && collapsed[0]!.startsWith("▸"));
  toolView.toggle();
  const expanded = toolView.render({ width: 40, height: 12 });
  check("展开态包含参数与结果", expanded.length > 1 && expanded.some((l) => l.includes("result:")));

  if (failures > 0) {
    process.exitCode = 1;
    console.error(`\nD81 FAILED: ${failures} 项断言未通过`);
  } else {
    console.log("\nD81 PASSED: 键入、补全、流式回复与工具折叠四幕全部符合预期");
  }
}

void main();
