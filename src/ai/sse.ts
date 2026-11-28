/**
 * D8：SSE（Server-Sent Events）子集解析器。
 *
 * 处理 OpenAI 兼容接口流式响应的 text/event-stream：
 * - 任意分片：半个事件、半行都可以跨 push 暂存
 * - 字段：data / event / id（retry 识别但忽略），冒号后单个空格可选
 * - 注释行（冒号开头）忽略；空行派发一个事件；多行 data 以 \n 连接
 * - 流结束时用 flush() 派发没有尾随空行的残余事件
 */

export interface SseEvent {
  data: string;
  event?: string;
  id?: string;
}

export const SSE_DONE = "[DONE]";

export function isDoneSentinel(data: string): boolean {
  return data.trim() === SSE_DONE;
}

export class SseParser {
  private buffer = "";
  private dataLines: string[] = [];
  private eventName: string | undefined;
  private lastEventId: string | undefined;

  /** 喂入任意大小的文本分片，返回本次已凑完整的事件。 */
  push(chunk: string): SseEvent[] {
    this.buffer += chunk;
    const events: SseEvent[] = [];

    let newlineIndex = this.buffer.indexOf("\n");
    while (newlineIndex !== -1) {
      let line = this.buffer.slice(0, newlineIndex);
      this.buffer = this.buffer.slice(newlineIndex + 1);
      if (line.endsWith("\r")) {
        line = line.slice(0, -1);
      }
      this.handleLine(line, events);
      newlineIndex = this.buffer.indexOf("\n");
    }
    return events;
  }

  /** 流正常结束后调用，派发不带末尾空行的残余事件。 */
  flush(): SseEvent[] {
    const events: SseEvent[] = [];
    if (this.buffer.length > 0) {
      this.handleLine(this.buffer, events);
      this.buffer = "";
    }
    this.dispatch(events);
    return events;
  }

  private handleLine(line: string, events: SseEvent[]): void {
    if (line === "") {
      this.dispatch(events);
      return;
    }
    if (line.startsWith(":")) {
      // SSE 注释/心跳，忽略
      return;
    }

    const colon = line.indexOf(":");
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? "" : line.slice(colon + 1);
    if (value.startsWith(" ")) {
      value = value.slice(1);
    }

    switch (field) {
      case "data":
        this.dataLines.push(value);
        break;
      case "event":
        this.eventName = value;
        break;
      case "id":
        this.lastEventId = value;
        break;
      default:
        // retry 及其它扩展字段本阶段忽略
        break;
    }
  }

  private dispatch(events: SseEvent[]): void {
    if (this.dataLines.length === 0 && this.eventName === undefined) {
      this.resetAccumulator();
      return;
    }
    const event: SseEvent = { data: this.dataLines.join("\n") };
    if (this.eventName !== undefined) {
      event.event = this.eventName;
    }
    if (this.lastEventId !== undefined) {
      event.id = this.lastEventId;
    }
    events.push(event);
    this.resetAccumulator();
  }

  private resetAccumulator(): void {
    this.dataLines = [];
    this.eventName = undefined;
  }
}
