import { describe, expect, it } from "vitest";
import {
  persistThenEmit,
  SessionWriteQueue,
  type SessionPersister,
} from "../src/harness/session-write-queue.ts";
import { assistantTextMessage, userTextMessage } from "../src/ai/types.ts";
import type { AgentMessage } from "../src/agent/types.ts";

/** 记录落盘顺序的假持久化后端，支持按条延迟与一次性故障。 */
class RecordingPersister implements SessionPersister {
  readonly log: string[] = [];
  readonly stored: AgentMessage[] = [];
  failOnce = false;

  async persist(messages: AgentMessage[]): Promise<void> {
    if (this.failOnce) {
      this.failOnce = false;
      throw new Error("disk unavailable");
    }
    for (const message of messages) {
      // 每条让出一个微任务，证明顺序不依赖同步执行
      await Promise.resolve();
      this.stored.push(message);
      this.log.push(
        message.role === "user" ? `persist:user:${text(message)}` : `persist:${message.role}`,
      );
    }
  }
}

function text(message: AgentMessage): string {
  return message.role === "custom"
    ? message.text
    : message.content.map((block) => (block.type === "text" ? block.text : "")).join("");
}

describe("SessionWriteQueue save points (D43)", () => {
  it("keeps busy-time writes invisible until a save point flushes them in order", async () => {
    const persister = new RecordingPersister();
    const queue = new SessionWriteQueue(persister);

    queue.enqueue(userTextMessage("steer-1"));
    queue.enqueue(userTextMessage("steer-2"));
    expect(queue.size).toBe(2);
    expect(persister.stored).toHaveLength(0);

    const flushed = await queue.savePoint();
    expect(flushed).toBe(2);
    expect(queue.size).toBe(0);
    expect(persister.stored.map((m) => text(m))).toEqual(["steer-1", "steer-2"]);
  });

  it("persists agent-emitted messages before pending writes at a save point", async () => {
    const persister = new RecordingPersister();
    const queue = new SessionWriteQueue(persister);
    queue.enqueue(userTextMessage("queued-during-turn"));

    await queue.savePoint([assistantTextMessage("agent reply")]);

    expect(persister.stored.map((m) => `${m.role}:${text(m)}`)).toEqual([
      "assistant:agent reply",
      "user:queued-during-turn",
    ]);
  });

  it("notifies subscribers only after persistence, in barrier order", async () => {
    const timeline: string[] = [];
    const queue = new SessionWriteQueue({
      async persist(messages) {
        await Promise.resolve();
        timeline.push(`persisted:${messages.length}`);
      },
    });
    queue.subscribe((event) => {
      timeline.push(`notify:${event.type}#${event.sequence}`);
    });
    queue.enqueue(userTextMessage("x"));

    await queue.savePoint();
    expect(timeline).toEqual(["persisted:1", "notify:save_point#1"]);
  });

  it("preserves the queue when persister fails so a retry loses nothing", async () => {
    const persister = new RecordingPersister();
    persister.failOnce = true;
    const queue = new SessionWriteQueue(persister);
    queue.enqueue(userTextMessage("must-survive"));

    await expect(queue.savePoint()).rejects.toThrow("disk unavailable");
    expect(queue.size).toBe(1);
    expect(persister.stored).toHaveLength(0);

    await expect(queue.savePoint()).resolves.toBe(1);
    expect(text(persister.stored[0]!)).toBe("must-survive");
  });

  it("abort-style failure cleanup still flushes pending writes at settlement", async () => {
    // 对应 PI 语义：abort 不丢弃 pending 写，操作失败清理时照常 flush
    const persister = new RecordingPersister();
    const queue = new SessionWriteQueue(persister);
    queue.enqueue(userTextMessage("written-before-abort"));

    const failedOperation = Promise.reject(new Error("AbortError"));
    await expect(failedOperation).rejects.toThrow("AbortError");
    // 失败清理路径显式 flush
    await expect(queue.savePoint()).resolves.toBe(1);
    expect(persister.stored).toHaveLength(1);
  });

  it("persistThenEmit awaits persistence before every sink and keeps sink order", async () => {
    const order: string[] = [];
    const slowSink = async (): Promise<void> => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      order.push("slow-sink");
    };
    const fastSink = (): void => {
      order.push("fast-sink");
    };

    await persistThenEmit(
      async () => {
        await Promise.resolve();
        order.push("persist");
      },
      [slowSink, fastSink],
      { type: "message_end" },
    );
    expect(order).toEqual(["persist", "slow-sink", "fast-sink"]);
  });
});
