/**
 * D55：JSONL 会话仓库；D57 起继承 BaseSessionRepository。
 *
 * PI 源码对照：packages/agent/src/harness/session/jsonl-repo.ts。
 * 会话 = 一行 header + 若干 append-only 条目行；重开时解析整个文件重建内存视图。
 * parentId 指向上一条目的 id（首条为 null），leaf 条目持久化当前分支位置。
 */

import type { SessionFileStore } from "./file-store.ts";
import { parseSessionFile } from "./parse.ts";
import {
  SESSION_FORMAT_VERSION,
  SessionError,
  type SessionHeader,
  type SessionTreeEntry,
} from "./types.ts";
import { BaseSessionRepository } from "./base-session-repository.ts";
import type { RepositoryIdOptions } from "./repository.ts";

export interface JsonlRepositoryOptions extends RepositoryIdOptions {
  sessionId: string;
  cwd: string;
}

export class JsonlSessionRepository extends BaseSessionRepository {
  private readonly store: SessionFileStore;
  private readonly header: SessionHeader;

  private constructor(store: SessionFileStore, header: SessionHeader, options: RepositoryIdOptions) {
    super(header.id, options);
    this.store = store;
    this.header = header;
  }

  /** 新会话写 header；已存在的文件解析重建。两种入口都返回可用仓库。 */
  static async open(
    store: SessionFileStore,
    options: JsonlRepositoryOptions,
  ): Promise<JsonlSessionRepository> {
    const idOptions: RepositoryIdOptions = {
      idFactory: options.idFactory,
      clock: options.clock,
    };
    const raw = await store.read();
    if (raw === null) {
      const header: SessionHeader = {
        type: "session",
        version: SESSION_FORMAT_VERSION,
        id: options.sessionId,
        timestamp: (options.clock ?? (() => new Date()))().toISOString(),
        cwd: options.cwd,
      };
      await store.write(`${JSON.stringify(header)}\n`);
      return new JsonlSessionRepository(store, header, idOptions);
    }

    const parsed = parseSessionFile(raw);
    if (parsed.header.id !== options.sessionId) {
      throw new SessionError(
        "invalid_session",
        `session id mismatch: file=${parsed.header.id} requested=${options.sessionId}`,
      );
    }
    const repo = new JsonlSessionRepository(store, parsed.header, idOptions);
    repo.entries = [...parsed.entries];
    repo.tailId = parsed.entries.length > 0
      ? parsed.entries[parsed.entries.length - 1]!.id
      : null;
    // leaf 是持久化游标：从最后一条 leaf 条目重建，而不是信任内存状态
    const lastLeaf = [...parsed.entries].reverse().find((entry) => entry.type === "leaf");
    repo.currentLeafTarget = lastLeaf?.type === "leaf" ? lastLeaf.targetId : null;
    return repo;
  }

  get sessionHeader(): SessionHeader {
    return { ...this.header };
  }

  protected async persistEntry(entry: SessionTreeEntry): Promise<void> {
    await this.store.append(`${JSON.stringify(entry)}\n`);
  }
}
