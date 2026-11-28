/**
 * D41：AgentHarness 的四类状态模型。
 *
 * PI 源码对照：packages/agent/src/harness/agent-harness.ts（179-201 行字段区）、
 * harness/types.ts、createTurnState()（395-430 行）。
 *
 * PI 的 AgentHarness 把状态按「变化速度与归属」分成四类，教学版原样保留这个切分：
 *
 * 1. HarnessConfig  活配置：运行中可改，getter 永远给最新值（模型、systemPrompt、工具白名单…）
 * 2. TurnSnapshot   轮次快照：每个 turn 开始时冻结一份，在途轮次不受后续改配置影响
 * 3. SessionState   会话状态：append-only 的消息 transcript 与会话 id（D55 起接 JSONL repo）
 * 4. PendingWrite   待落盘写：文件变更先入队，save point（D43）统一确认落盘
 */

import type { AgentMessage } from "../agent/types.ts";

/** 第 1 类：活配置。字段都可以在两次 turn 之间修改。 */
export interface HarnessConfig {
  modelRef: string;
  systemPrompt: string;
  activeToolNames: string[];
  maxTurns: number;
  maxToolErrors: number;
}

/** 第 2 类：轮次快照。createTurnState() 产出，之后只读。 */
export interface TurnSnapshot {
  sessionId: string;
  startedAt: number;
  modelRef: string;
  systemPrompt: string;
  activeToolNames: string[];
  maxTurns: number;
  maxToolErrors: number;
  /** 与 PI 一致：数组是快照拷贝，消息对象本身 append-only 不可变，共享引用安全。 */
  messages: AgentMessage[];
}

/** 第 3 类：会话状态。教学版先持有内存 transcript，D55 换成 JSONL 会话树。 */
export interface SessionState {
  id: string;
  messages: AgentMessage[];
}

/** 第 4 类：待落盘写。 */
export type PendingWriteStatus = "pending" | "done" | "failed";

export type PendingWriteKind = "write" | "edit";

export interface PendingWrite {
  path: string;
  kind: PendingWriteKind;
  status: PendingWriteStatus;
  enqueuedAt: number;
  error?: string;
}
