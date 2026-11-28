/**
 * D8/D9：Assistant 消息事件流。
 *
 * PI 源码对照：packages/ai/src/utils/event-stream.ts 的 AssistantMessageEventStream。
 * 教学版事件集合：text_delta（D8）、tool_call_delta（D9）、done。
 * 传输错误不走事件，统一用 EventStream.fail() 让 result() reject、迭代器抛出。
 */

import type { AssistantMessage } from "./types.ts";
import { EventStream } from "./event-stream.ts";

export type AssistantMessageEvent =
  | { type: "text_delta"; delta: string }
  | {
      type: "tool_call_delta";
      /** OpenAI 用 index 标识同批并行工具调用，也是落盘排序键。 */
      index: number;
      id?: string;
      name?: string;
      /** 截至当前分片尽力解析出的参数对象，可能为部分结构或空对象。 */
      arguments: Record<string, unknown>;
    }
  | { type: "done"; message: AssistantMessage };

export class AssistantMessageEventStream extends EventStream<
  AssistantMessageEvent,
  AssistantMessage
> {
  constructor() {
    super(
      (event) => event.type === "done",
      (event) => {
        if (event.type === "done") {
          return event.message;
        }
        throw new Error("AssistantMessageEventStream: terminal event must be done");
      },
    );
  }
}

export function createAssistantMessageEventStream(): AssistantMessageEventStream {
  return new AssistantMessageEventStream();
}
