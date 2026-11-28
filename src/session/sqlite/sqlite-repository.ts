/**
 * D62：SQLite 会话后端（Node 24 内置 node:sqlite，零新增依赖）。
 *
 * PI 源码对照：packages/storage/sqlite-node/src/sqlite/repo.ts。
 * 适配层独立成目录：核心包（base/repository/types）不引用任何 sqlite 符号，
 * 本类只通过实现 SessionRepository 契约接入，工厂由调用方注入。
 */

import { DatabaseSync } from "node:sqlite";
import { BaseSessionRepository } from "../base-session-repository.ts";
import type { RepositoryIdOptions } from "../repository.ts";
import { SessionError, type SessionTreeEntry } from "../types.ts";

const DDL = `
CREATE TABLE IF NOT EXISTS session_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS session_entries (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  parent_id TEXT,
  type TEXT NOT NULL,
  timestamp TEXT NOT NULL,
  payload TEXT NOT NULL
);
`;

export interface SqliteRepositoryOptions extends RepositoryIdOptions {
  sessionId: string;
  cwd: string;
}

export class SqliteSessionRepository extends BaseSessionRepository {
  private readonly db: DatabaseSync;

  private constructor(db: DatabaseSync, sessionId: string, options: RepositoryIdOptions) {
    super(sessionId, options);
    this.db = db;
  }

  static open(db: DatabaseSync, options: SqliteRepositoryOptions): SqliteSessionRepository {
    db.exec(DDL);
    const meta = db.prepare("SELECT key, value FROM session_meta").all() as Array<{
      key: string;
      value: string;
    }>;
    const metaMap = new Map(meta.map((row) => [row.key, row.value]));

    if (metaMap.size === 0) {
      const insert = db.prepare("INSERT INTO session_meta (key, value) VALUES (?, ?)");
      insert.run("session_id", options.sessionId);
      insert.run("cwd", options.cwd);
      insert.run("format_version", "1");
      insert.run("created_at", new Date().toISOString());
    } else if (metaMap.get("session_id") !== options.sessionId) {
      throw new SessionError(
        "invalid_session",
        `session id mismatch: db=${metaMap.get("session_id")} requested=${options.sessionId}`,
      );
    }

    const repo = new SqliteSessionRepository(db, options.sessionId, options);
    const rows = db
      .prepare("SELECT id, parent_id, payload FROM session_entries ORDER BY seq ASC")
      .all() as Array<{ id: string; parent_id: string | null; payload: string }>;

    const entries: SessionTreeEntry[] = rows.map((row) => JSON.parse(row.payload) as SessionTreeEntry);
    repo.entries = entries;
    repo.tailId = entries.length > 0 ? entries[entries.length - 1]!.id : null;
    const lastLeaf = [...entries].reverse().find((entry) => entry.type === "leaf");
    repo.currentLeafTarget = lastLeaf?.type === "leaf" ? lastLeaf.targetId : undefined;
    return repo;
  }

  protected async persistEntry(entry: SessionTreeEntry): Promise<void> {
    this.db
      .prepare(
        `INSERT INTO session_entries (id, parent_id, type, timestamp, payload)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(entry.id, entry.parentId, entry.type, entry.timestamp, JSON.stringify(entry));
  }
}
