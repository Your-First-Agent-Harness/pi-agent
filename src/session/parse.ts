/**
 * D55：JSONL 会话文件解析（纯函数，零文件依赖）。
 *
 * PI 源码对照：session/jsonl-repo.ts 的 header 校验（83-105 行）。
 * 规则：
 * - 第 1 行必须是 SessionHeader，type/version/id/timestamp/cwd 逐字段校验
 * - 其余每行是一个树条目，公共头部四字段必填
 * - 任何损坏行报 SessionError 并给出行号，调用方可以区分「整体不可用」与「尾部未提交」
 */

import type {
  MessageEntry,
  ParsedSession,
  SessionHeader,
  SessionTreeEntry,
} from "./types.ts";
import { SESSION_FORMAT_VERSION, SessionError } from "./types.ts";

export function parseSessionFile(text: string): ParsedSession {
  const lines = text.split("\n");
  // 尾部换行产生的空串不算行；中间空行属于损坏
  if (lines[lines.length - 1] === "") {
    lines.pop();
  }
  if (lines.length === 0) {
    throw new SessionError("invalid_session", "session file is empty");
  }

  const header = parseHeader(lines[0]!, 1);
  const entries: SessionTreeEntry[] = [];
  for (let index = 1; index < lines.length; index += 1) {
    const line = lines[index]!;
    if (line.trim() === "") {
      throw new SessionError("invalid_session", "blank line in session entries", index + 1);
    }
    entries.push(parseEntry(line, index + 1));
  }
  return { header, entries };
}

function parseHeader(line: string, lineNumber: number): SessionHeader {
  const value = parseJsonLine(line, lineNumber) as Record<string, unknown>;
  if (value.type !== "session") {
    throw new SessionError("invalid_session", "first line is not a valid session header", lineNumber);
  }
  if (value.version !== SESSION_FORMAT_VERSION) {
    throw new SessionError(
      "invalid_session",
      `unsupported session version: ${String(value.version)} (expected ${SESSION_FORMAT_VERSION})`,
      lineNumber,
    );
  }
  if (typeof value.id !== "string" || value.id.length === 0) {
    throw new SessionError("invalid_session", "session header is missing id", lineNumber);
  }
  if (typeof value.timestamp !== "string" || value.timestamp.length === 0) {
    throw new SessionError("invalid_session", "session header is missing timestamp", lineNumber);
  }
  if (typeof value.cwd !== "string" || value.cwd.length === 0) {
    throw new SessionError("invalid_session", "session header is missing cwd", lineNumber);
  }
  return {
    type: "session",
    version: SESSION_FORMAT_VERSION,
    id: value.id,
    timestamp: value.timestamp,
    cwd: value.cwd,
  };
}

function parseEntry(line: string, lineNumber: number): SessionTreeEntry {
  const value = parseJsonLine(line, lineNumber) as Record<string, unknown>;
  for (const field of ["type", "id", "parentId", "timestamp"] as const) {
    const candidate = value[field];
    if (field === "parentId") {
      if (candidate !== null && typeof candidate !== "string") {
        throw new SessionError("invalid_session", `entry field ${field} must be string or null`, lineNumber);
      }
    } else if (typeof candidate !== "string" || candidate.length === 0) {
      throw new SessionError("invalid_session", `entry is missing field ${field}`, lineNumber);
    }
  }

  if (value.type === "message") {
    if (value.message === undefined || value.message === null) {
      throw new SessionError("invalid_session", "message entry is missing message", lineNumber);
    }
    return {
      type: "message",
      id: value.id as string,
      parentId: value.parentId as string | null,
      timestamp: value.timestamp as string,
      message: value.message as unknown as MessageEntry["message"],
      ...(value.usage !== undefined ? { usage: value.usage as MessageEntry["usage"] } : {}),
    };
  }

  if (value.type === "leaf") {
    if (value.targetId !== null && typeof value.targetId !== "string") {
      throw new SessionError("invalid_session", "leaf targetId must be string or null", lineNumber);
    }
    return {
      type: "leaf",
      id: value.id as string,
      parentId: value.parentId as string | null,
      timestamp: value.timestamp as string,
      targetId: value.targetId,
    };
  }

  if (value.type === "compaction") {
    if (typeof value.summary !== "string" || value.summary.length === 0) {
      throw new SessionError("invalid_session", "compaction entry is missing summary", lineNumber);
    }
    if (typeof value.firstKeptEntryId !== "string" || value.firstKeptEntryId.length === 0) {
      throw new SessionError(
        "invalid_session",
        "compaction entry is missing firstKeptEntryId",
        lineNumber,
      );
    }
    if (typeof value.tokensBefore !== "number" || value.tokensBefore < 0) {
      throw new SessionError(
        "invalid_session",
        "compaction tokensBefore must be a non-negative number",
        lineNumber,
      );
    }
    return {
      type: "compaction",
      id: value.id as string,
      parentId: value.parentId as string | null,
      timestamp: value.timestamp as string,
      summary: value.summary,
      firstKeptEntryId: value.firstKeptEntryId,
      tokensBefore: value.tokensBefore,
      ...(value.usage !== undefined ? { usage: value.usage as MessageEntry["usage"] } : {}),
    };
  }

  if (value.type === "branch_summary") {
    if (typeof value.summary !== "string" || value.summary.length === 0) {
      throw new SessionError("invalid_session", "branch_summary is missing summary", lineNumber);
    }
    if (typeof value.fromId !== "string" || value.fromId.length === 0) {
      throw new SessionError("invalid_session", "branch_summary is missing fromId", lineNumber);
    }
    if (!isStringArray(value.readFiles) || !isStringArray(value.modifiedFiles)) {
      throw new SessionError(
        "invalid_session",
        "branch_summary file lists must be string arrays",
        lineNumber,
      );
    }
    return {
      type: "branch_summary",
      id: value.id as string,
      parentId: value.parentId as string | null,
      timestamp: value.timestamp as string,
      summary: value.summary,
      fromId: value.fromId,
      readFiles: value.readFiles,
      modifiedFiles: value.modifiedFiles,
    };
  }

  throw new SessionError(
    "invalid_session",
    `unsupported entry type: ${String(value.type)}`,
    lineNumber,
  );
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function parseJsonLine(line: string, lineNumber: number): unknown {
  try {
    return JSON.parse(line);
  } catch (error) {
    throw new SessionError(
      "invalid_session",
      `malformed JSON: ${error instanceof Error ? error.message : String(error)}`,
      lineNumber,
    );
  }
}
