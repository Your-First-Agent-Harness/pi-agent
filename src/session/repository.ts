/**
 * D57：会话仓库契约。
 *
 * PI 源码对照：packages/agent/src/harness/session/repository.ts、memory-repo.ts。
 * 教学版先定义「单个会话的条目存储」契约，多会话注册表（create/open/list）后续扩展。
 * 内存实现与 JSONL 文件实现共用同一套契约测试，行为差异只允许存在于持久化方式。
 */

import type { AgentMessage } from "../agent/types.ts";
import type { Usage } from "../context/usage.ts";
import type {
  BranchSummaryEntry,
  CompactionEntry,
  LeafEntry,
  MessageEntry,
  SessionTreeEntry,
} from "./types.ts";
import type { SearchHit, SearchOptions } from "./search.ts";

export interface NewCompactionInput {
  summary: string;
  firstKeptEntryId: string;
  tokensBefore: number;
  usage?: Usage;
}

export interface NewBranchSummaryInput {
  summary: string;
  fromId: string;
  readFiles: string[];
  modifiedFiles: string[];
}

export interface SessionRepository {
  readonly sessionId: string;
  readonly length: number;

  appendMessage(message: AgentMessage, usage?: Usage): Promise<MessageEntry>;
  appendCompaction(input: NewCompactionInput): Promise<CompactionEntry>;
  appendBranchSummary(input: NewBranchSummaryInput): Promise<BranchSummaryEntry>;
  setLeaf(targetId: string | null): Promise<LeafEntry>;
  forkFrom(entryId: string): Promise<LeafEntry>;

  getCurrentLeaf(): string | null;
  getEntry(id: string): SessionTreeEntry | undefined;
  /** 沿 parentId 从 leaf 回溯到根，返回根→leaf 的完整条目链（含 compaction，不含 leaf 游标）。 */
  branchEntries(startId?: string): SessionTreeEntry[];
  /** 沿 parentId 从 leaf 回溯到根，返回根→leaf 的消息条目（leaf/compaction 标记除外）。 */
  entriesOnBranch(startId?: string): SessionTreeEntry[];
  messagesOnBranch(): AgentMessage[];
  /** 分支内搜索；全文件扫描请对 allEntries 使用 searchEntries。 */
  search(options: SearchOptions): SearchHit[];
}

export interface RepositoryIdOptions {
  idFactory?: () => string;
  clock?: () => Date;
}
