/**
 * D55：会话条目类型。
 *
 * PI 源码对照：packages/agent/src/harness/types.ts 的 SessionTreeEntryBase（375 行）、
 * MessageEntry（382 行），session/jsonl-repo.ts 的 SessionHeader（version: 3）。
 *
 * 教学版格式版本从 1 起步，文件结构与 PI 同构：
 *   第 1 行：SessionHeader
 *   第 2 行起：每行一个 SessionTreeEntry（append-only，永不修改）
 *
 * 会话是追加日志，不是可变数据库——没有 update/delete，「修改状态」= 追加新条目。
 */

import type { AgentMessage } from "../agent/types.ts";

/**
 * 当前格式版本。v1 线性、v2 树、v3 角色改名的演进见 migrations.ts；
 * 教学版直接以 v3（树 + custom 角色）作为落盘格式。
 */
export const SESSION_FORMAT_VERSION = 3;

export interface SessionHeader {
  type: "session";
  version: number;
  id: string;
  timestamp: string;
  cwd: string;
}

/** 所有树条目的公共头部：前向引用父条目，null 表示根。 */
export interface SessionEntryBase {
  type: string;
  id: string;
  parentId: string | null;
  timestamp: string;
}

export interface MessageEntry extends SessionEntryBase {
  type: "message";
  message: AgentMessage;
  /** D64：模型上报的 token usage，用户/工具消息缺省。 */
  usage?: import("../context/usage.ts").Usage;
}

/**
 * 分支末端标记（D56）。targetId 指向当前分支最后一个条目，null 表示根。
 * 切换分支 = 追加新的 leaf 条目，历史永不修改；重开时从最后一条 leaf 重建位置。
 */
export interface LeafEntry extends SessionEntryBase {
  type: "leaf";
  targetId: string | null;
}

export type SessionTreeEntry = MessageEntry | LeafEntry;

/** 解析器产出的完整会话文件结构。 */
export interface ParsedSession {
  header: SessionHeader;
  entries: SessionTreeEntry[];
}

export type SessionErrorCode = "invalid_session" | "io_error";

export class SessionError extends Error {
  readonly code: SessionErrorCode;
  /** 损坏行号（1 起，含 header 行）；非行级问题为 undefined。 */
  readonly line?: number;

  constructor(code: SessionErrorCode, message: string, line?: number) {
    super(line === undefined ? message : `${message} (line ${line})`);
    this.name = "SessionError";
    this.code = code;
    this.line = line;
  }
}
