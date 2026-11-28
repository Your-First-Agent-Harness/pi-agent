/**
 * D8：Assistant 消息事件流。
 *
 * PI 源码对照：packages/ai/src/utils/event-stream.ts 的 AssistantMessageEventStream。
 * 教学版事件集合只保留 text_delta 与 done；传输错误不走事件，统一用 EventStream.fail()
 * 让 result() reject、迭代器抛出，错误路径只有一条。
 * D9 会加入 tool_call_delta。
 */

import type { AssistantMessage } from "./types.ts";
import { EventStream } from "./event-stream.ts";

export type AssistantMessageEvent =
  | { type: "text_delta"; delta: string }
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
