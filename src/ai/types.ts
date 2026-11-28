/**
 * D4：消息与内容块类型。
 *
 * PI 源码对照：packages/ai/src/types.ts（第 347–445 行的真实定义）。
 * 字段命名与 PI 保持一致（thinking / toolCall / toolUse），方便日后直接读源码；
 * 教学版做了三处精简，后续天数再补回：
 * - AssistantMessage 暂不带 api/provider/model/usage（D6 加模型元数据，D64 加 usage/成本）
 * - UserMessage.content 暂时只支持内容块数组，不支持裸字符串
 * - 省略诊断信息、缓存签名等 Provider 专属字段
 */

// ---------------------------------------------------------------------------
// 内容块：一条消息由若干类型化内容块组成，这是 PI 贯穿所有包的通用交换格式
// ---------------------------------------------------------------------------

export interface TextContent {
  type: "text";
  text: string;
}

export interface ThinkingContent {
  type: "thinking";
  thinking: string;
}

export interface ImageContent {
  type: "image";
  /** base64 编码的图片数据，不含 data: 前缀。 */
  data: string;
  mimeType: string;
}

export interface ToolCall {
  type: "toolCall";
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export type UserContentBlock = TextContent | ImageContent;
export type AssistantContentBlock = TextContent | ThinkingContent | ToolCall;
export type ToolResultContentBlock = TextContent | ImageContent;
export type ContentBlock = UserContentBlock | AssistantContentBlock | ToolResultContentBlock;

/** 与 PI 完全一致的停止原因枚举。 */
export type StopReason = "pending" | "stop" | "length" | "toolUse" | "error" | "aborted";

// ---------------------------------------------------------------------------
// 消息：LLM 只理解 user / assistant / toolResult 三种角色
// ---------------------------------------------------------------------------

export interface UserMessage {
  role: "user";
  content: UserContentBlock[];
  /** Unix 毫秒时间戳。 */
  timestamp: number;
}

export interface AssistantMessage {
  role: "assistant";
  content: AssistantContentBlock[];
  stopReason: StopReason;
  timestamp: number;
}

export interface ToolResultMessage {
  role: "toolResult";
  toolCallId: string;
  toolName: string;
  content: ToolResultContentBlock[];
  isError: boolean;
  timestamp: number;
}

export type Message = UserMessage | AssistantMessage | ToolResultMessage;

// ---------------------------------------------------------------------------
// 构造助手：让测试和 demo 不用每次手写完整对象
// 对照 PI：packages/ai/src/providers/faux.ts 的 fauxText / fauxToolCall
// ---------------------------------------------------------------------------

export function textBlock(text: string): TextContent {
  return { type: "text", text };
}

export function thinkingBlock(thinking: string): ThinkingContent {
  return { type: "thinking", thinking };
}

export function imageBlock(data: string, mimeType: string): ImageContent {
  return { type: "image", data, mimeType };
}

let toolCallSequence = 0;

export function toolCallBlock(
  name: string,
  args: Record<string, unknown>,
  id?: string,
): ToolCall {
  toolCallSequence += 1;
  return {
    type: "toolCall",
    id: id ?? `tool-${toolCallSequence}`,
    name,
    arguments: args,
  };
}

export function userTextMessage(text: string, timestamp: number = Date.now()): UserMessage {
  return { role: "user", content: [textBlock(text)], timestamp };
}

export function assistantTextMessage(
  text: string,
  stopReason: StopReason = "stop",
  timestamp: number = Date.now(),
): AssistantMessage {
  return { role: "assistant", content: [textBlock(text)], stopReason, timestamp };
}

export function toolResultMessage(
  toolCallId: string,
  toolName: string,
  text: string,
  isError = false,
  timestamp: number = Date.now(),
): ToolResultMessage {
  return {
    role: "toolResult",
    toolCallId,
    toolName,
    content: [textBlock(text)],
    isError,
    timestamp,
  };
}

// ---------------------------------------------------------------------------
// 类型守卫与派生查询
// ---------------------------------------------------------------------------

export function isUserMessage(message: Message): message is UserMessage {
  return message.role === "user";
}

export function isAssistantMessage(message: Message): message is AssistantMessage {
  return message.role === "assistant";
}

export function isToolResultMessage(message: Message): message is ToolResultMessage {
  return message.role === "toolResult";
}

/** 取出 assistant 消息中的全部工具调用；无工具调用时返回空数组。 */
export function extractToolCalls(message: AssistantMessage): ToolCall[] {
  return message.content.filter(
    (block): block is ToolCall => block.type === "toolCall",
  );
}

/** 拼接消息中全部文本块（thinking 不算文本）。 */
export function textOf(message: Message): string {
  return message.content
    .filter((block): block is TextContent => block.type === "text")
    .map((block) => block.text)
    .join("");
}
