/**
 * D43：待落盘会话写与 save point。
 *
 * PI 源码对照：packages/agent/docs/agent-harness.md
 * 「Pending session writes」「Save points」两节，agent-harness.ts 的
 * pendingSessionWrites 字段与 save point flush 流程。
 *
 * 规则（教学版原样保留 PI 语义）：
 * - 操作进行中（phase 非 idle）产生的会话写不直接进 transcript，先入 pending 队列
 * - pending 写「总会被持久化」：save point、操作收尾、失败清理三个时机都会 flush
 * - abort 不丢弃 pending 写
 * - save point 的顺序：本轮 agent 消息先持久化，pending 写排在其后，全部落盘后才通知订阅者
 * - persister 失败时队列原样保留，允许重试，不丢消息
 */

import type { AgentMessage } from "../agent/types.ts";

/** 持久化后端：D55 起由 JSONL 会话仓库实现，测试用内存假对象。 */
export interface SessionPersister {
  persist(messages: AgentMessage[]): Promise<void>;
}

type Sink = (event: SavePointEvent) => void | Promise<void>;

export interface SavePointEvent {
  type: "save_point";
  flushed: number;
  sequence: number;
}

export class SessionWriteQueue {
  private pending: AgentMessage[] = [];
  private readonly persister: SessionPersister;
  private sequence = 0;
  private readonly sinks = new Set<Sink>();

  constructor(persister: SessionPersister) {
    this.persister = persister;
  }

  /** 忙时写请求入队；入队顺序即未来落盘顺序。 */
  enqueue(message: AgentMessage): void {
    this.pending.push(message);
  }

  get size(): number {
    return this.pending.length;
  }

  /** 只看不移除，失败清理时用来盘点还有哪些写没落地。 */
  peek(): AgentMessage[] {
    return [...this.pending];
  }

  subscribe(sink: Sink): () => void {
    this.sinks.add(sink);
    return () => {
      this.sinks.delete(sink);
    };
  }

  /**
   * save point：按序把 pending 写交给 persister。
   * 持久化成功才清空队列并通知订阅者；失败原样保留，可重试。
   * 返回本次 flush 的消息数。
   */
  async savePoint(agentMessages: AgentMessage[] = []): Promise<number> {
    const batch = [...agentMessages, ...this.pending];
    if (batch.length === 0) {
      return 0;
    }
    // 先持久化（agent 消息在前、pending 写在后），落盘成功才动队列
    await this.persister.persist(batch);
    const flushed = this.pending.length;
    this.pending = [];
    this.sequence += 1;
    const event: SavePointEvent = {
      type: "save_point",
      flushed,
      sequence: this.sequence,
    };
    // 通知在持久化之后：订阅者读到的 transcript 一定已包含本批消息
    for (const sink of this.sinks) {
      await sink(event);
    }
    return flushed;
  }
}

/**
 * message_end 屏障：先完成持久化，再把事件分发给订阅者。
 * 对照 PI「Agent-emitted messages are persisted on message_end」与 Agent 类的
 * barrier 语义（D37）——慢订阅者只会延迟通知，不可能读到尚未落盘的消息。
 */
export async function persistThenEmit<T>(
  persist: () => Promise<void>,
  sinks: Array<(event: T) => void | Promise<void>>,
  event: T,
): Promise<void> {
  await persist();
  for (const sink of sinks) {
    await sink(event);
  }
}
