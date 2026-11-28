/**
 * D55：JSONL 会话仓库。
 *
 * PI 源码对照：packages/agent/src/harness/session/jsonl-repo.ts。
 * 会话 = 一行 header + 若干 append-only 条目行；重开时解析整个文件重建内存视图。
 * parentId 指向上一条目的 id（首条为 null），为 D56 的树导航打底。
 */

import type { AgentMessage } from "../agent/types.ts";
import type { SessionFileStore } from "./file-store.ts";
import { parseSessionFile } from "./parse.ts";
import {
  SESSION_FORMAT_VERSION,
  SessionError,
  type MessageEntry,
  type SessionHeader,
  type SessionTreeEntry,
} from "./types.ts";

export interface JsonlRepositoryOptions {
  sessionId: string;
  cwd: string;
  idFactory?: () => string;
  clock?: () => Date;
}

export class JsonlSessionRepository {
  private readonly store: SessionFileStore;
  private readonly idFactory: () => string;
  private readonly clock: () => Date;
  private readonly header: SessionHeader;
  private entries: SessionTreeEntry[] = [];
  private tailId: string | null = null;

  private constructor(store: SessionFileStore, header: SessionHeader, options: {
    idFactory: () => string;
    clock: () => Date;
  }) {
    this.store = store;
    this.header = header;
    this.idFactory = options.idFactory;
    this.clock = options.clock;
  }

  /** 新会话写 header；已存在的文件解析重建。两种入口都返回可用仓库。 */
  static async open(store: SessionFileStore, options: JsonlRepositoryOptions): Promise<JsonlSessionRepository> {
    const idFactory = options.idFactory ?? (() => crypto.randomUUID());
    const clock = options.clock ?? (() => new Date());
    const raw = await store.read();
    if (raw === null) {
      const header: SessionHeader = {
        type: "session",
        version: SESSION_FORMAT_VERSION,
        id: options.sessionId,
        timestamp: clock().toISOString(),
        cwd: options.cwd,
      };
      await store.write(`${JSON.stringify(header)}\n`);
      return new JsonlSessionRepository(store, header, { idFactory, clock });
    }

    const parsed = parseSessionFile(raw);
    if (parsed.header.id !== options.sessionId) {
      throw new SessionError(
        "invalid_session",
        `session id mismatch: file=${parsed.header.id} requested=${options.sessionId}`,
      );
    }
    const repo = new JsonlSessionRepository(store, parsed.header, { idFactory, clock });
    repo.entries = [...parsed.entries];
    repo.tailId = parsed.entries.length > 0
      ? parsed.entries[parsed.entries.length - 1]!.id
      : null;
    return repo;
  }

  get sessionId(): string {
    return this.header.id;
  }

  /** 防御拷贝；外部拿不到可变内部数组。 */
  get allEntries(): SessionTreeEntry[] {
    return [...this.entries];
  }

  get length(): number {
    return this.entries.length;
  }

  getEntry(id: string): SessionTreeEntry | undefined {
    return this.entries.find((entry) => entry.id === id);
  }

  /** 追加一条消息条目，parentId 自动链接当前尾部。 */
  async appendMessage(message: AgentMessage): Promise<MessageEntry> {
    const entry: MessageEntry = {
      type: "message",
      id: this.idFactory(),
      parentId: this.tailId,
      timestamp: this.clock().toISOString(),
      message,
    };
    await this.store.append(`${JSON.stringify(entry)}\n`);
    this.entries.push(entry);
    this.tailId = entry.id;
    return structuredClone(entry);
  }
}
