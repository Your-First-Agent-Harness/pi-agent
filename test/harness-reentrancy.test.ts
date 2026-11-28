import { describe, expect, it } from "vitest";
import { SessionWriteQueue } from "../src/harness/session-write-queue.ts";
import type { AgentMessage } from "../src/agent/types.ts";
import {
  assistantTextMessage,
  toolResultMessage,
  userTextMessage,
} from "../src/ai/types.ts";

function textOf(message: AgentMessage): string {
  if (message.role === "custom") {
    return message.text;
  }
  return message.content.map((block) => (block.type === "text" ? block.text : "")).join("");
}

/**
 * D45 重入测试：监听器/钩子运行在 harness 的事件栈上，它们自己发起的写入
 * 必须安全入队，最终 transcript 顺序确定、无丢失。
 */
describe("harness reentrancy (D45)", () => {
  it("a save-point subscriber can enqueue another write without loss or deadlock", async () => {
    const stored: string[] = [];
    const queue = new SessionWriteQueue({
      async persist(messages) {
        stored.push(...messages.map((message) => textOf(message)));
      },
    });

    // 监听器在通知过程中（harness 事件栈上）再入队一条写
    queue.subscribe((event) => {
      if (event.sequence === 1) {
        queue.enqueue(userTextMessage("write-from-subscriber"));
      }
    });

    queue.enqueue(userTextMessage("first"));
    await queue.savePoint();
    expect(stored).toEqual(["first"]);
    expect(queue.size).toBe(1);

    // 重入产生的写不丢，在下一个 save point 落盘
    await queue.savePoint();
    expect(stored).toEqual(["first", "write-from-subscriber"]);
    expect(queue.size).toBe(0);
  });

  it("writes enqueued from tool hooks flush in source order after agent messages", async () => {
    const stored: string[] = [];
    const queue = new SessionWriteQueue({
      async persist(messages) {
        stored.push(...messages.map((message) => `${message.role}:${textOf(message)}`));
      },
    });

    // 模拟 afterToolCall 钩子：每个工具结果触发一条会话写入
    const toolResults = [
      toolResultMessage("c1", "read", "file contents", false),
      toolResultMessage("c2", "edit", "diff ok", false),
    ];
    for (const result of toolResults) {
      queue.enqueue(userTextMessage(`note:${result.toolName}`));
    }

    // save point：本轮 assistant 消息先持久化，钩子产生的 pending 写按源顺序随后
    await queue.savePoint([assistantTextMessage("turn summary")]);

    expect(stored).toEqual([
      "assistant:turn summary",
      "user:note:read",
      "user:note:edit",
    ]);
  });

  it("reentrant enqueue during a failed save point survives for retry", async () => {
    let failNext = true;
    const queue = new SessionWriteQueue({
      async persist() {
        if (failNext) {
          failNext = false;
          throw new Error("io glitch");
        }
      },
    });
    queue.subscribe(() => {
      // 即使 save point 失败，通知根本不会发出；重入写只能在成功路径发生
    });
    queue.enqueue(userTextMessage("durable"));

    await expect(queue.savePoint()).rejects.toThrow("io glitch");
    expect(queue.peek()).toHaveLength(1);

    // 失败后由钩子补偿逻辑再入队一条，重试时两条都要落盘、顺序确定
    queue.enqueue(userTextMessage("compensation"));
    const stored: string[] = [];
    const retry = new SessionWriteQueue({
      async persist(messages) {
        stored.push(...messages.map((message) => textOf(message)));
      },
    });
    for (const message of queue.peek()) {
      retry.enqueue(message);
    }
    await retry.savePoint();
    expect(stored).toEqual(["durable", "compensation"]);
  });
});
