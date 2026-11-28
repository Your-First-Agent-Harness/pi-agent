/**
 * D86：会话后端与会话运行时接缝。
 *
 * PI 源码对照：packages/server/src/types.ts。
 * PiServer 不直接拥有 Agent：持久化（SessionBackend）与运行中的会话
 * （SessionRuntime）是两个可替换接口，D86 的测试用内存假实现驱动，
 * 后续接真 Agent 时只需提供另一套实现，协议层代码不动。
 */

import type {
  JsonValue,
  ModelMetadata,
  ModelRef,
  SessionPhase,
  SessionSnapshot,
  SessionSummary,
  ThinkingLevel,
} from "../schemas.ts";
import type { PiServerError } from "./errors.ts";

export type MaybePromise<T> = T | Promise<T>;

export interface CreateSessionOptions {
  /** 服务端分配的抗碰撞 ID；后端必须原样持久化这个 ID。 */
  id: string;
  cwd?: string;
  name?: string;
  model?: ModelRef;
  thinkingLevel?: ThinkingLevel;
}

export type SessionRuntimeEvent =
  | { type: "snapshot" }
  | { type: "progress"; progress: JsonValue }
  | { type: "error"; error: PiServerError };

/** 一个被独占获取的持久会话；冲突操作必须拒绝而不是排队。 */
export interface SessionRuntime {
  snapshot(): MaybePromise<SessionSnapshot>;
  getPhase(): SessionPhase;
  prompt(input: { text: string }): Promise<void>;
  steer(input: { text: string }): Promise<void>;
  abort(): Promise<void>;
  setModel(model: ModelRef): Promise<void>;
  setThinking(level: ThinkingLevel): Promise<void>;
  subscribe(listener: (event: SessionRuntimeEvent) => void): () => void;
  dispose(): Promise<void>;
}

/** 持久存储与运行时获取边界。 */
export interface SessionBackend {
  listSessions(): Promise<SessionSummary[]>;
  listModels(): Promise<ModelMetadata[]>;
  createSession(options: CreateSessionOptions): Promise<SessionRuntime>;
  openSession(sessionId: string): Promise<SessionRuntime>;
}
