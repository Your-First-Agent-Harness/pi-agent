/**
 * D70：branch summarization（分支摘要）。
 *
 * PI 源码对照：packages/agent/src/harness/compaction/branch-summarization.ts。
 * 三件事对应任务卡：
 *   ① 结构化摘要：从工具调用累计文件操作（read/write/edit），清单随条目持久化
 *   ② 导航即生成：navigateWithSummary 在 setLeaf 前自动摘要旧分支的独有内容
 *   ③ 瞬时错误退避重试：withRetry 只重试 transient，指数退避且事件序列可观测
 *
 * 摘要文本由注入的 BranchSummaryProvider 生成（faux 离线可跑），
 * 文件操作清单由本模块确定性追加，保证「摘要包含关键文件变更」不依赖模型自觉。
 */

import type { AgentMessage } from "../agent/types.ts";
import type { SessionRepository } from "../session/repository.ts";
import {
  SessionError,
  type BranchSummaryEntry,
  type LeafEntry,
  type SessionTreeEntry,
} from "../session/types.ts";

/** 分支上累计的文件操作；同名路径去重，保留首次出现顺序。 */
export interface FileOperations {
  readFiles: string[];
  modifiedFiles: string[];
}

const READ_TOOL = "read";
const MODIFY_TOOLS = new Set(["write", "edit"]);

function addUnique(list: string[], value: string): void {
  if (value.length > 0 && !list.includes(value)) {
    list.push(value);
  }
}

/** 从 assistant 消息的 toolCall 块提取文件操作；bash 没有 path 参数，不计入。 */
export function extractFileOperations(messages: AgentMessage[]): FileOperations {
  const fileOps: FileOperations = { readFiles: [], modifiedFiles: [] };
  for (const message of messages) {
    if (message.role !== "assistant") {
      continue;
    }
    for (const block of message.content) {
      if (block.type !== "toolCall") {
        continue;
      }
      const path = typeof block.arguments.path === "string" ? block.arguments.path : "";
      if (block.name === READ_TOOL) {
        addUnique(fileOps.readFiles, path);
      } else if (MODIFY_TOOLS.has(block.name)) {
        addUnique(fileOps.modifiedFiles, path);
      }
    }
  }
  return fileOps;
}

/** 文件清单的确定性 Markdown 段落；模型摘要之后追加，空清单显式写 (none)。 */
export function formatFileOperations(fileOps: FileOperations): string {
  const lines = ["", "## File operations", "### Read"];
  lines.push(...(fileOps.readFiles.length > 0 ? fileOps.readFiles.map((path) => `- ${path}`) : ["- (none)"]));
  lines.push("### Modified");
  lines.push(
    ...(fileOps.modifiedFiles.length > 0 ? fileOps.modifiedFiles.map((path) => `- ${path}`) : ["- (none)"]),
  );
  return lines.join("\n");
}

/** 旧分支相对目标分支的独有条目（根→旧 leaf 顺序），基于最近公共祖先切分。 */
export function collectDivergingEntries(
  repo: SessionRepository,
  oldLeafId: string,
  targetId: string,
): SessionTreeEntry[] {
  const oldPath = new Set(repo.branchEntries(oldLeafId).map((entry) => entry.id));
  const targetChain = repo.branchEntries(targetId);
  let ancestorId: string | null = null;
  for (let i = targetChain.length - 1; i >= 0; i -= 1) {
    if (oldPath.has(targetChain[i]!.id)) {
      ancestorId = targetChain[i]!.id;
      break;
    }
  }

  const diverging: SessionTreeEntry[] = [];
  let cursor: string | null = oldLeafId;
  while (cursor !== null && cursor !== ancestorId) {
    const entry = repo.getEntry(cursor);
    if (!entry) {
      throw new SessionError("invalid_session", `branch entry not found: ${cursor}`);
    }
    diverging.push(entry);
    cursor = entry.parentId;
  }
  return diverging.reverse();
}

/** 分支摘要只摘 user/assistant 消息；toolResult 附属于工具调用，不单独入摘要。 */
function summarizableMessages(entries: SessionTreeEntry[]): AgentMessage[] {
  return entries
    .flatMap((entry) => (entry.type === "message" ? [entry.message] : []))
    .filter((message) => message.role !== "toolResult");
}

// ---------------------------------------------------------------------------
// 重试：只重试瞬时错误，aborted/确定性失败不重试；sleep 注入保证测试零等待
// ---------------------------------------------------------------------------

export type BranchSummaryErrorCode = "transient" | "aborted" | "summarization_failed";

export class BranchSummaryError extends Error {
  readonly code: BranchSummaryErrorCode;

  constructor(code: BranchSummaryErrorCode, message: string) {
    super(message);
    this.name = "BranchSummaryError";
    this.code = code;
  }
}

export type RetryEvent =
  | { type: "attempt_started"; attempt: number }
  | { type: "retry_scheduled"; attempt: number; delayMs: number }
  | { type: "attempt_succeeded"; attempt: number }
  | { type: "failed"; attempts: number };

export interface RetryOptions {
  /** 总尝试次数（含首次）。 */
  maxAttempts: number;
  /** 首次退避基数；第 n 次重试等待 baseDelayMs * 2^(n-1)。 */
  baseDelayMs: number;
  sleep?: (delayMs: number) => Promise<void>;
  isRetryable?: (error: unknown) => boolean;
}

const defaultSleep = (delayMs: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, delayMs));

function defaultIsRetryable(error: unknown): boolean {
  return error instanceof BranchSummaryError && error.code === "transient";
}

export async function withRetry<T>(
  fn: () => Promise<T>,
  options: RetryOptions,
  onEvent?: (event: RetryEvent) => void,
): Promise<T> {
  const sleep = options.sleep ?? defaultSleep;
  const isRetryable = options.isRetryable ?? defaultIsRetryable;
  let lastError: unknown;

  for (let attempt = 1; attempt <= options.maxAttempts; attempt += 1) {
    onEvent?.({ type: "attempt_started", attempt });
    try {
      const value = await fn();
      onEvent?.({ type: "attempt_succeeded", attempt });
      return value;
    } catch (error) {
      lastError = error;
      const attemptsLeft = attempt < options.maxAttempts;
      if (!attemptsLeft || !isRetryable(error)) {
        onEvent?.({ type: "failed", attempts: attempt });
        throw error;
      }
      const delayMs = options.baseDelayMs * 2 ** (attempt - 1);
      onEvent?.({ type: "retry_scheduled", attempt, delayMs });
      await sleep(delayMs);
    }
  }
  throw lastError;
}

// ---------------------------------------------------------------------------
// 摘要生成与导航集成
// ---------------------------------------------------------------------------

export type BranchSummaryProvider = (
  messages: AgentMessage[],
  fileOps: FileOperations,
) => Promise<string>;

export interface BranchSummaryRun {
  entry: BranchSummaryEntry;
  fileOps: FileOperations;
  events: RetryEvent[];
}

/**
 * 摘要旧分支独有内容并落一条 branch_summary 条目（挂在当前 leaf 下）。
 * 没有可摘要消息时返回 undefined。
 */
export async function summarizeBranch(
  repo: SessionRepository,
  oldLeafId: string,
  targetId: string,
  provider: BranchSummaryProvider,
  retryOptions: RetryOptions = { maxAttempts: 3, baseDelayMs: 200 },
): Promise<BranchSummaryRun | undefined> {
  const diverging = collectDivergingEntries(repo, oldLeafId, targetId);
  const messages = summarizableMessages(diverging);
  if (messages.length === 0) {
    return undefined;
  }
  const fileOps = extractFileOperations(messages);
  const events: RetryEvent[] = [];
  const modelSummary = await withRetry(
    () => provider(messages, fileOps),
    retryOptions,
    (event) => events.push(event),
  );
  const summary = `${modelSummary}${formatFileOperations(fileOps)}`;
  const entry = await repo.appendBranchSummary({
    summary,
    fromId: oldLeafId,
    readFiles: fileOps.readFiles,
    modifiedFiles: fileOps.modifiedFiles,
  });
  return { entry, fileOps, events };
}

export interface NavigationResult {
  leaf: LeafEntry;
  summary?: BranchSummaryEntry;
}

/**
 * ② 导航即生成：切换 leaf 前，如果旧分支存在独有消息，先自动生成分支摘要，
 * 再执行 setLeaf。目标就是当前 leaf 时不生成摘要。
 */
export async function navigateWithSummary(
  repo: SessionRepository,
  targetId: string,
  provider: BranchSummaryProvider,
  retryOptions?: RetryOptions,
): Promise<NavigationResult> {
  const oldLeafId = repo.getCurrentLeaf();
  let summary: BranchSummaryEntry | undefined;
  if (oldLeafId !== null && oldLeafId !== targetId) {
    const run = await summarizeBranch(repo, oldLeafId, targetId, provider, retryOptions);
    summary = run?.entry;
  }
  const leaf = await repo.setLeaf(targetId);
  return { leaf, ...(summary ? { summary } : {}) };
}
