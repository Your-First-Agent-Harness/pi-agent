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
  type LeafEntry,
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
  /** 显式 leaf 指针；未做过分支操作时为 null，此时当前分支末端即 tailId。 */
  private currentLeafTarget: string | null = null;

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
    // leaf 是持久化游标：从最后一条 leaf 条目重建，而不是信任内存状态
    const lastLeaf = [...parsed.entries].reverse().find((entry) => entry.type === "leaf");
    repo.currentLeafTarget = lastLeaf?.type === "leaf" ? lastLeaf.targetId : null;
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

  /** 当前分支末端 id：显式 leaf 优先，否则取文件尾部。 */
  getCurrentLeaf(): string | null {
    return this.currentLeafTarget ?? this.tailId;
  }

  /**
   * 切换/创建分支：追加一条持久化 leaf 条目。
   * targetId 必须是已存在的条目 id（null = 回到根）。
   */
  async setLeaf(targetId: string | null): Promise<LeafEntry> {
    if (targetId !== null && !this.entries.some((entry) => entry.id === targetId)) {
      throw new SessionError("invalid_session", `unknown leaf target: ${targetId}`);
    }
    const entry = await this.persistLeaf(targetId);
    this.currentLeafTarget = targetId;
    return entry;
  }

  /** 落一条 leaf 条目并推进文件尾部；leaf 是持久化游标，不能只改内存。 */
  private async persistLeaf(targetId: string | null): Promise<LeafEntry> {
    const entry: LeafEntry = {
      type: "leaf",
      id: this.idFactory(),
      parentId: this.tailId,
      timestamp: this.clock().toISOString(),
      targetId,
    };
    await this.store.append(`${JSON.stringify(entry)}\n`);
    this.entries.push(entry);
    this.tailId = entry.id;
    return structuredClone(entry);
  }

  /** 在指定条目处分叉：等价于 setLeaf 后由后续 appendMessage 挂接新消息。 */
  async forkFrom(entryId: string): Promise<LeafEntry> {
    return this.setLeaf(entryId);
  }

  /**
   * 沿 parentId 从当前 leaf（或指定起点）回溯到根，返回从根到 leaf 的有序条目。
   * leaf 条目本身是游标不是内容，返回值只包含消息条目。
   */
  entriesOnBranch(startId?: string): SessionTreeEntry[] {
    const byId = new Map(this.entries.map((entry) => [entry.id, entry]));
    let cursor: string | null = startId ?? this.getCurrentLeaf();
    const chain: SessionTreeEntry[] = [];
    const guard = new Set<string>();
    while (cursor !== null) {
      if (guard.has(cursor)) {
        throw new SessionError("invalid_session", `parent cycle detected at ${cursor}`);
      }
      guard.add(cursor);
      const entry = byId.get(cursor);
      if (!entry) {
        throw new SessionError("invalid_session", `dangling parent reference: ${cursor}`);
      }
      if (entry.type === "message") {
        chain.push(entry);
      }
      cursor = entry.parentId;
    }
    return chain.reverse();
  }

  /** 只取当前分支上的消息，便于重建 LLM transcript。 */
  messagesOnBranch(): AgentMessage[] {
    return this.entriesOnBranch()
      .filter((entry): entry is MessageEntry => entry.type === "message")
      .map((entry) => entry.message);
  }

  /** 追加一条消息条目，parentId 链接当前分支末端（分叉后不再是文件尾部）。 */
  async appendMessage(message: AgentMessage): Promise<MessageEntry> {
    const entry: MessageEntry = {
      type: "message",
      id: this.idFactory(),
      parentId: this.getCurrentLeaf(),
      timestamp: this.clock().toISOString(),
      message,
    };
    await this.store.append(`${JSON.stringify(entry)}\n`);
    this.entries.push(entry);
    this.tailId = entry.id;
    // 显式 leaf 模式下，分支末端随新消息前移并立刻持久化新 leaf 条目，
    // 否则重开时只能看到旧 leaf（D56 回归测试捕获的缺陷）
    if (this.currentLeafTarget !== null) {
      await this.persistLeaf(entry.id);
      this.currentLeafTarget = entry.id;
    }
    return structuredClone(entry);
  }
}
