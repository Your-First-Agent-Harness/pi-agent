/**
 * D69：auto-compaction（上下文自动压缩）。
 *
 * PI 源码对照：packages/agent/src/harness/compaction/compaction.ts。
 * 教学版四要素对应任务卡：
 *   ① 阈值判断 shouldCompact：contextTokens > contextWindow - reserveTokens
 *   ② 反向累计切点 findCutPoint：从尾部按 token 估算反向累计，落在 user 轮次边界
 *   ③ CompactionEntry + firstKeptEntryId：摘要作为树上的追加条目，历史不删除
 *   ④ rebuildContext：重建后的 LLM 上下文 = 摘要消息 + 保留段
 *
 * 摘要生成通过 SummaryProvider 注入：测试与离线 demo 用 faux 脚本，
 * 本模块不直接依赖任何模型 Provider。
 */

import type { AgentMessage } from "../agent/types.ts";
import type { SessionRepository } from "../session/repository.ts";
import {
  SessionError,
  type CompactionEntry,
  type MessageEntry,
  type SessionTreeEntry,
} from "../session/types.ts";

export interface CompactionSettings {
  enabled: boolean;
  /** 为摘要 prompt 与输出预留的 token 数。 */
  reserveTokens: number;
  /** 压缩后保留的近期上下文 token 预算。 */
  keepRecentTokens: number;
}

/** 与 PI 同量级的教学默认值。 */
export const DEFAULT_COMPACTION_SETTINGS: CompactionSettings = {
  enabled: true,
  reserveTokens: 16_384,
  keepRecentTokens: 20_000,
};

function safeJsonStringify(value: unknown): string {
  try {
    return JSON.stringify(value) ?? "undefined";
  } catch {
    return "[unserializable]";
  }
}

/**
 * 单条消息的 token 估算：保守字符启发式（4 字符 ≈ 1 token，PI 同款口径）。
 * image 块在教学版不计 token，真实实现按固定估值计入，见任务卡延伸阅读。
 */
export function estimateTokens(message: AgentMessage): number {
  let chars = 0;
  switch (message.role) {
    case "custom":
      chars = message.text.length;
      break;
    case "assistant":
      for (const block of message.content) {
        if (block.type === "text") {
          chars += block.text.length;
        } else if (block.type === "thinking") {
          chars += block.thinking.length;
        } else {
          chars += block.name.length + safeJsonStringify(block.arguments).length;
        }
      }
      break;
    case "user":
    case "toolResult":
      chars = message.content
        .filter((block): block is { type: "text"; text: string } => block.type === "text")
        .map((block) => block.text)
        .join("").length;
      break;
  }
  return Math.ceil(chars / 4);
}

export function estimateContextTokens(messages: AgentMessage[]): number {
  return messages.reduce((sum, message) => sum + estimateTokens(message), 0);
}

/** ① 阈值判断：超过「窗口 - 预留线」才压缩；关闭时永远 false。 */
export function shouldCompact(
  contextTokens: number,
  contextWindow: number,
  settings: CompactionSettings,
): boolean {
  if (!settings.enabled) {
    return false;
  }
  return contextTokens > contextWindow - settings.reserveTokens;
}

function isMessageEntry(entry: SessionTreeEntry): entry is MessageEntry {
  return entry.type === "message";
}

/**
 * ② 反向累计切点。
 * 从尾部反向累加消息的估算 token，达到 keepRecentTokens 后，
 * 取该位置之后（含）最近的 user 消息作为切点——绝不切断 assistant + toolResult 轮次。
 * 返回 branchEntries 下标；无安全切点时返回 -1。
 */
export function findCutPoint(entries: SessionTreeEntry[], keepRecentTokens: number): number {
  let accumulated = 0;
  let crossedAt = -1;
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const entry = entries[i]!;
    if (entry.type !== "message") {
      continue;
    }
    accumulated += estimateTokens(entry.message);
    if (accumulated >= keepRecentTokens) {
      crossedAt = i;
      break;
    }
  }
  if (crossedAt <= 0) {
    return -1;
  }
  for (let i = crossedAt; i < entries.length; i += 1) {
    const entry = entries[i]!;
    if (entry.type === "message" && entry.message.role === "user") {
      return i;
    }
  }
  return -1;
}

export interface CompactionPreparation {
  /** 保留段第一个条目的 id（写入 CompactionEntry）。 */
  firstKeptEntryId: string;
  /** 同一下标在传入 entries 中的位置。 */
  firstKeptIndex: number;
  /** 交给摘要器的旧消息（含上一轮摘要，若存在）。 */
  messagesToSummarize: AgentMessage[];
  /** 原样保留的近期消息。 */
  retainedMessages: AgentMessage[];
  /** 压缩前的上下文 token 估算。 */
  tokensBefore: number;
  /** 上一轮压缩摘要，供摘要器做增量更新。 */
  previousSummary?: string;
}

/**
 * 压缩准备（纯函数）：处理重复压缩边界——从最后一条 compaction 的
 * firstKeptEntryId 之后开始算，旧摘要通过 previousSummary 带入。
 * 没有可压缩内容时返回 undefined。
 */
export function prepareCompaction(
  entries: SessionTreeEntry[],
  settings: CompactionSettings,
): CompactionPreparation | undefined {
  let boundaryStart = 0;
  let previousSummary: string | undefined;
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const entry = entries[i]!;
    if (entry.type === "compaction") {
      previousSummary = entry.summary;
      const keptIndex = entries.findIndex((candidate) => candidate.id === entry.firstKeptEntryId);
      boundaryStart = keptIndex >= 0 ? keptIndex : i + 1;
      break;
    }
  }

  const bounded = entries.slice(boundaryStart);
  const boundaryMessages = bounded.filter(isMessageEntry);
  if (boundaryMessages.length === 0) {
    return undefined;
  }
  const tokensBefore = estimateContextTokens(boundaryMessages.map((entry) => entry.message));

  const relativeCut = findCutPoint(bounded, settings.keepRecentTokens);
  if (relativeCut <= 0) {
    return undefined;
  }
  const absoluteCut = boundaryStart + relativeCut;
  const messagesToSummarize = bounded
    .slice(0, relativeCut)
    .filter(isMessageEntry)
    .map((entry) => entry.message);
  const retainedMessages = bounded
    .slice(relativeCut)
    .filter(isMessageEntry)
    .map((entry) => entry.message);
  if (messagesToSummarize.length === 0 || retainedMessages.length === 0) {
    return undefined;
  }
  const firstKept = entries[absoluteCut]!;
  if (firstKept.type === "leaf") {
    return undefined;
  }
  return {
    firstKeptEntryId: firstKept.id,
    firstKeptIndex: absoluteCut,
    messagesToSummarize,
    retainedMessages,
    tokensBefore,
    ...(previousSummary ? { previousSummary } : {}),
  };
}

/** 摘要生成接缝：faux 脚本与真实模型都实现这个接口。 */
export type SummaryProvider = (
  messages: AgentMessage[],
  previousSummary?: string,
) => Promise<string>;

export interface CompactionRun {
  entry: CompactionEntry;
  preparation: CompactionPreparation;
  summary: string;
}

/** 无条件执行一次压缩（调用方负责先做阈值判断）；无可压缩内容时返回 undefined。 */
export async function compactSession(
  repo: SessionRepository,
  settings: CompactionSettings,
  summarize: SummaryProvider,
): Promise<CompactionRun | undefined> {
  const preparation = prepareCompaction(repo.branchEntries(), settings);
  if (!preparation) {
    return undefined;
  }
  const summary = await summarize(preparation.messagesToSummarize, preparation.previousSummary);
  const entry = await repo.appendCompaction({
    summary,
    firstKeptEntryId: preparation.firstKeptEntryId,
    tokensBefore: preparation.tokensBefore,
  });
  return { entry, preparation, summary };
}

/** 阈值门 + 压缩的组合入口；未触发或无可压缩内容时返回 undefined。 */
export async function maybeCompact(
  repo: SessionRepository,
  contextWindow: number,
  settings: CompactionSettings,
  summarize: SummaryProvider,
): Promise<CompactionRun | undefined> {
  if (!settings.enabled) {
    return undefined;
  }
  const contextTokens = estimateContextTokens(repo.messagesOnBranch());
  if (!shouldCompact(contextTokens, contextWindow, settings)) {
    return undefined;
  }
  return compactSession(repo, settings, summarize);
}

/** 重建后摘要消息的固定前缀，让模型明确这是压缩 checkpoint 而非用户原话。 */
export const COMPACTION_SUMMARY_PREFIX = "## Context summary (compaction)\n\n";

/**
 * ④ 上下文重建：存在 compaction 条目时，LLM 只见「摘要 user 消息 + 保留段」，
 * 被压缩的原始消息不可见；没有压缩条目时返回全部消息（与历史行为一致）。
 * 摘要以 user 角色呈现是教学版刻意选择：CustomMessage 会在 convertToLlm 被过滤，
 * 摘要必须是 LLM 可见消息。
 */
export function rebuildContext(entries: SessionTreeEntry[]): AgentMessage[] {
  let lastCompaction: CompactionEntry | undefined;
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const entry = entries[i]!;
    if (entry.type === "compaction") {
      lastCompaction = entry;
      break;
    }
  }
  if (!lastCompaction) {
    return entries.filter(isMessageEntry).map((entry) => entry.message);
  }
  const compaction = lastCompaction;
  const keptIndex = entries.findIndex((entry) => entry.id === compaction.firstKeptEntryId);
  if (keptIndex < 0) {
    throw new SessionError(
      "invalid_session",
      `compaction references missing entry: ${compaction.firstKeptEntryId}`,
    );
  }
  const summaryMessage: AgentMessage = {
    role: "user",
    content: [{ type: "text", text: COMPACTION_SUMMARY_PREFIX + compaction.summary }],
    timestamp: Date.now(),
  };
  const tail = entries
    .slice(keptIndex)
    .filter(isMessageEntry)
    .map((entry) => entry.message);
  return [summaryMessage, ...tail];
}
