/**
 * D55：JSONL 会话仓库；D57 起继承 BaseSessionRepository。
 *
 * PI 源码对照：packages/agent/src/harness/session/jsonl-repo.ts。
 * 会话 = 一行 header + 若干 append-only 条目行；重开时解析整个文件重建内存视图。
 * parentId 指向上一条目的 id（首条为 null），leaf 条目持久化当前分支位置。
 */

import type { SessionFileStore } from "./file-store.ts";
import { parseSessionFile } from "./parse.ts";
import { recoverSessionText, type RecoveryResult } from "./recovery.ts";
import { migrateSessionFile, type MigrationResult } from "./migrations.ts";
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
    // leaf 是持久化游标：从最后一条 leaf 条目重建，而不是信任内存状态；
    // 没有 leaf 条目时保持 undefined（隐式 tail 模式），不能写成 null（那是显式回根）
    const lastLeaf = [...parsed.entries].reverse().find((entry) => entry.type === "leaf");
    repo.currentLeafTarget = lastLeaf?.type === "leaf" ? lastLeaf.targetId : undefined;
    return repo;
  }

  get sessionHeader(): SessionHeader {
    return { ...this.header };
  }

  /**
   * D59：崩溃恢复入口。检测并截掉 SIGKILL 留下的未提交尾部行，
   * 再走正常 open 重建；中间行损坏直接抛 SessionError，不静默丢数据。
   */
  static async recover(
    store: SessionFileStore,
    options: JsonlRepositoryOptions,
  ): Promise<{ repo: JsonlSessionRepository; recovery: RecoveryResult }> {
    const raw = await store.read();
    if (raw === null) {
      throw new SessionError("io_error", "cannot recover: session file does not exist");
    }
    const recovery = recoverSessionText(raw);
    if (recovery.recovered) {
      await store.write(recovery.text);
    }
    const repo = await JsonlSessionRepository.open(store, options);
    return { repo, recovery };
  }

  protected async persistEntry(entry: SessionTreeEntry): Promise<void> {
    await this.store.append(`${JSON.stringify(entry)}\n`);
  }

  /**
   * D63：把旧版本会话迁移到当前格式并就地重写，再正常 open。
   * 已是当前版本时 applied 为空数组、文件不重写。
   */
  static async migrate(
    store: SessionFileStore,
    options: JsonlRepositoryOptions,
  ): Promise<{ repo: JsonlSessionRepository; migration: MigrationResult }> {
    const raw = await store.read();
    if (raw === null) {
      throw new SessionError("io_error", "cannot migrate: session file does not exist");
    }
    const migration = migrateSessionFile(raw);
    if (migration.applied.length > 0) {
      await store.write(migration.text);
    }
    const repo = await JsonlSessionRepository.open(store, options);
    return { repo, migration };
  }
}
