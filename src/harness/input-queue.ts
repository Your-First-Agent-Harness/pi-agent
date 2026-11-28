/**
 * D46：steering / follow-up 输入队列。
 *
 * PI 源码对照：packages/agent/src/harness/agent-harness.ts 的 steerQueue/followUpQueue
 * （196-199 行）、drainQueuedMessages（472-483 行）、steer/followUp 入口（749-760 行），
 * QueueMode 定义在 packages/agent/src/types.ts（50 行）。
 *
 * 两类插话的区别在消费时机（由上层 harness 决定），队列机制本身一致：
 * - steer：运行中插话，在最近的安全点（turn 边界）注入
 * - follow-up：排队等当前 run 自然结束后再处理
 * - one-at-a-time：每个安全点只放行一条，避免插话淹没模型上下文
 * - all：一次排空，适合批处理场景
 *
 * 入队的相位守卫（idle 拒绝）由 PhaseMachine.assertBusy 提供，本类只做队列语义。
 */

import type { UserMessage } from "../ai/types.ts";

export type QueueMode = "all" | "one-at-a-time";

export class InputQueue {
  private items: UserMessage[] = [];
  private currentMode: QueueMode;

  constructor(mode: QueueMode = "one-at-a-time") {
    this.currentMode = mode;
  }

  get mode(): QueueMode {
    return this.currentMode;
  }

  setMode(mode: QueueMode): void {
    this.currentMode = mode;
  }

  enqueue(message: UserMessage): void {
    this.items.push(message);
  }

  get size(): number {
    return this.items.length;
  }

  /** 只读不移除，UI 展示待处理插话用。 */
  peek(): UserMessage[] {
    return [...this.items];
  }

  /**
   * 安全点排空：all 一次取走全部，one-at-a-time 每次最多一条。
   * 调用方负责在通知/注入失败时 restore 把消息放回队首。
   */
  drain(mode: QueueMode = this.currentMode): UserMessage[] {
    return mode === "all" ? this.items.splice(0) : this.items.splice(0, 1);
  }

  /** 排空后下游失败的补偿：按原顺序放回队首，不丢消息。 */
  restore(messages: UserMessage[]): void {
    this.items.unshift(...messages);
  }
}
