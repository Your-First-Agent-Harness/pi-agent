/**
 * D57：会话仓库契约。
 *
 * PI 源码对照：packages/agent/src/harness/session/repository.ts、memory-repo.ts。
 * 教学版先定义「单个会话的条目存储」契约，多会话注册表（create/open/list）后续扩展。
 * 内存实现与 JSONL 文件实现共用同一套契约测试，行为差异只允许存在于持久化方式。
 */

import type { AgentMessage } from "../agent/types.ts";
import type { LeafEntry, MessageEntry, SessionTreeEntry } from "./types.ts";
import type { SearchHit, SearchOptions } from "./search.ts";

export interface SessionRepository {
  readonly sessionId: string;
  readonly length: number;

  appendMessage(message: AgentMessage): Promise<MessageEntry>;
  setLeaf(targetId: string | null): Promise<LeafEntry>;
  forkFrom(entryId: string): Promise<LeafEntry>;

  getCurrentLeaf(): string | null;
  getEntry(id: string): SessionTreeEntry | undefined;
  /** 沿 parentId 从 leaf 回溯到根，返回根→leaf 的有序条目（leaf 游标条目除外）。 */
  entriesOnBranch(startId?: string): SessionTreeEntry[];
  messagesOnBranch(): AgentMessage[];
  /** 分支内搜索；全文件扫描请对 allEntries 使用 searchEntries。 */
  search(options: SearchOptions): SearchHit[];
}

export interface RepositoryIdOptions {
  idFactory?: () => string;
  clock?: () => Date;
}
