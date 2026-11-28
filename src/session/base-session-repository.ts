/**
 * D57：会话仓库公共基类。
 *
 * 树结构、leaf 追踪、parentId 回溯在内存/JSONL 两个实现里完全相同，
 * 差异只在「条目如何持久化」——子类实现 persistEntry 即可。
 */

import type { AgentMessage } from "../agent/types.ts";
import type { Usage } from "../context/usage.ts";
import { SessionError, type LeafEntry, type MessageEntry, type SessionTreeEntry } from "./types.ts";
import type { RepositoryIdOptions, SessionRepository } from "./repository.ts";
import { searchEntries, type SearchHit, type SearchOptions } from "./search.ts";

export abstract class BaseSessionRepository implements SessionRepository {
  protected entries: SessionTreeEntry[] = [];
  protected tailId: string | null = null;
  /**
   * undefined = 尚无显式 leaf 条目，当前分支末端隐式等于 tailId；
   * null = 显式回到根；string = 显式分支末端。三种状态不能用 ?? 合并。
   */
  protected currentLeafTarget: string | null | undefined = undefined;
  protected readonly idFactory: () => string;
  protected readonly clock: () => Date;

  protected constructor(
    readonly sessionId: string,
    options: RepositoryIdOptions,
  ) {
    this.idFactory = options.idFactory ?? (() => crypto.randomUUID());
    this.clock = options.clock ?? (() => new Date());
  }

  /** 子类持久化钩子：内存实现 no-op，JSONL 实现 append 一行。 */
  protected abstract persistEntry(entry: SessionTreeEntry): Promise<void>;

  get length(): number {
    return this.entries.length;
  }

  get allEntries(): SessionTreeEntry[] {
    return [...this.entries];
  }

  getCurrentLeaf(): string | null {
    return this.currentLeafTarget === undefined ? this.tailId : this.currentLeafTarget;
  }

  getEntry(id: string): SessionTreeEntry | undefined {
    return this.entries.find((entry) => entry.id === id);
  }

  async setLeaf(targetId: string | null): Promise<LeafEntry> {
    if (targetId !== null && !this.entries.some((entry) => entry.id === targetId)) {
      throw new SessionError("invalid_session", `unknown leaf target: ${targetId}`);
    }
    const entry = await this.persistLeaf(targetId);
    this.currentLeafTarget = targetId;
    return entry;
  }

  async forkFrom(entryId: string): Promise<LeafEntry> {
    return this.setLeaf(entryId);
  }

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

  messagesOnBranch(): AgentMessage[] {
    return this.entriesOnBranch()
      .filter((entry): entry is MessageEntry => entry.type === "message")
      .map((entry) => entry.message);
  }

  /** 默认只搜当前分支路径；要全文件扫描请对 allEntries 直接调 searchEntries。 */
  search(options: SearchOptions): SearchHit[] {
    return searchEntries(this.entriesOnBranch(), options);
  }

  async appendMessage(message: AgentMessage, usage?: Usage): Promise<MessageEntry> {
    const entry: MessageEntry = {
      type: "message",
      id: this.idFactory(),
      parentId: this.getCurrentLeaf(),
      timestamp: this.clock().toISOString(),
      message,
      ...(usage ? { usage } : {}),
    };
    await this.persistEntry(entry);
    this.entries.push(entry);
    this.tailId = entry.id;
    // 显式 leaf 模式下分支头随消息前移，并立刻持久化新 leaf 条目
    if (this.currentLeafTarget !== undefined) {
      await this.persistLeaf(entry.id);
      this.currentLeafTarget = entry.id;
    }
    return structuredClone(entry);
  }

  private async persistLeaf(targetId: string | null): Promise<LeafEntry> {
    const entry: LeafEntry = {
      type: "leaf",
      id: this.idFactory(),
      parentId: this.tailId,
      timestamp: this.clock().toISOString(),
      targetId,
    };
    await this.persistEntry(entry);
    this.entries.push(entry);
    this.tailId = entry.id;
    return structuredClone(entry);
  }
}
