/**
 * D41：HarnessState —— 四类状态的持有者与快照工厂。
 *
 * PI 源码对照：packages/agent/src/harness/agent-harness.ts 的字段区与 createTurnState()。
 * 本文件只负责状态语义，phase 状态机在 D42 加入，save point 在 D43 加入。
 */

import type { AgentMessage } from "../agent/types.ts";
import type {
  HarnessConfig,
  PendingWrite,
  PendingWriteKind,
  PendingWriteStatus,
  SessionState,
  TurnSnapshot,
} from "./types.ts";

export interface HarnessStateOptions {
  sessionId: string;
  config: HarnessConfig;
  clock?: () => number;
}

export class HarnessState {
  private configState: HarnessConfig;
  private sessionState: SessionState;
  private readonly writes: PendingWrite[] = [];
  private readonly clock: () => number;

  constructor(options: HarnessStateOptions) {
    this.configState = cloneConfig(options.config);
    this.sessionState = { id: options.sessionId, messages: [] };
    this.clock = options.clock ?? Date.now;
  }

  /**
   * 活配置 getter：每次返回全新防御拷贝，读到的永远是最新值，
   * 调用方改返回对象不会污染内部状态。在途轮次持有的是 TurnSnapshot，不是这个对象。
   */
  get config(): HarnessConfig {
    return cloneConfig(this.configState);
  }

  /** 局部更新活配置；数组字段整体替换，不接受原地修改。 */
  updateConfig(patch: Partial<HarnessConfig>): HarnessConfig {
    this.configState = { ...this.configState, ...patch };
    return this.config;
  }

  get session(): SessionState {
    return { id: this.sessionState.id, messages: [...this.sessionState.messages] };
  }

  appendMessages(messages: AgentMessage[]): void {
    this.sessionState.messages.push(...messages);
  }

  /**
   * 轮次快照工厂（对照 PI createTurnState）：
   * 冻结此刻的 config 与 transcript，之后改配置/追加消息都不影响已发出的快照。
   */
  createTurnState(): TurnSnapshot {
    return {
      sessionId: this.sessionState.id,
      startedAt: this.clock(),
      modelRef: this.configState.modelRef,
      systemPrompt: this.configState.systemPrompt,
      activeToolNames: [...this.configState.activeToolNames],
      maxTurns: this.configState.maxTurns,
      maxToolErrors: this.configState.maxToolErrors,
      messages: [...this.sessionState.messages],
    };
  }

  enqueuePendingWrite(path: string, kind: PendingWriteKind): PendingWrite {
    const write: PendingWrite = {
      path,
      kind,
      status: "pending",
      enqueuedAt: this.clock(),
    };
    this.writes.push(write);
    return { ...write };
  }

  markPendingWrite(path: string, status: Exclude<PendingWriteStatus, "pending">, error?: string): void {
    const target = this.writes.find((write) => write.path === path && write.status === "pending");
    if (!target) {
      throw new Error(`no pending write for path: ${path}`);
    }
    target.status = status;
    if (error !== undefined) {
      target.error = error;
    }
  }

  /** 待落盘写台账的防御拷贝，D43 的 save point 会消费它。 */
  get pendingWrites(): PendingWrite[] {
    return this.writes.map((write) => ({ ...write }));
  }
}

function cloneConfig(config: HarnessConfig): HarnessConfig {
  return {
    ...config,
    activeToolNames: [...config.activeToolNames],
  };
}
