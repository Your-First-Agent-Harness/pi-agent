/**
 * D73 G3 联验脚本（离线 faux，零 token，退出码即验收结论）。
 *
 * 运行：npm run accept:g3
 *
 * 第一部分：10/30/50/100 轮长任务 benchmark。
 *   每轮注入一条 FACT 关键事实和固定填充，faux 摘要器把被压缩消息里的 FACT
 *   原样带入摘要（含跨重复压缩的 previousSummary 链）。断言：
 *   1. 每个规模都真实触发了压缩
 *   2. 重建上下文首条是压缩摘要，消息数不随轮次线性膨胀（有上界）
 *   3. 最早的 FACT 在 100 轮后仍然存活，且全部 FACT 无一丢失
 *   4. 最后一轮回复原文保留（尾部保留段）
 *
 * 第二部分：G3 能力矩阵——分支摘要、skills、system prompt、usage 预算、
 * SQLite 后端、UTF-8 截断各跑一条确定性断言。
 */

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  COMPACTION_SUMMARY_PREFIX,
  UsageAccumulator,
  assembleSystemPrompt,
  estimateContextTokens,
  loadSkills,
  maybeCompact,
  navigateWithSummary,
  rebuildContext,
  type CompactionSettings,
  type SkillFileSystem,
  type SummaryProvider,
} from "../src/context/index.ts";
import { truncateMiddle } from "../src/tools/truncate.ts";
import { InMemorySessionRepository } from "../src/session/memory-repository.ts";
import { SqliteSessionRepository } from "../src/session/sqlite/sqlite-repository.ts";
import {
  assistantTextMessage,
  toolCallBlock,
  userTextMessage,
} from "../src/ai/types.ts";
import type { AgentMessage } from "../src/agent/types.ts";
import { err, fsError, ok, type Result } from "../src/tools/result.ts";
import type { FsError } from "../src/tools/result.ts";

let passed = 0;
let failed = 0;

function assert(condition: unknown, label: string): asserts condition {
  if (condition) {
    passed += 1;
    console.log(`  ✓ ${label}`);
  } else {
    failed += 1;
    process.exitCode = 1;
    console.error(`  ✗ ${label}`);
  }
}

const FACT_PATTERN = /FACT: [^\n]+/g;

function messageText(message: AgentMessage): string {
  if (message.role === "custom") {
    return message.text;
  }
  if (message.role === "assistant") {
    return message.content
      .filter((block) => block.type === "text")
      .map((block) => (block.type === "text" ? block.text : ""))
      .join("\n");
  }
  return message.content
    .filter((block) => block.type === "text")
    .map((block) => (block.type === "text" ? block.text : ""))
    .join("\n");
}

/**
 * faux 摘要器：不做智能概括，只把输入消息与上一轮摘要里的 FACT 原样汇总。
 * 这让「关键事实不丢」成为可确定性断言的性质，而不是模型心情。
 */
const factPreservingSummarizer: SummaryProvider = async (messages, previousSummary) => {
  const facts = new Set<string>();
  for (const match of previousSummary?.match(FACT_PATTERN) ?? []) {
    facts.add(match);
  }
  for (const message of messages) {
    for (const match of messageText(message).match(FACT_PATTERN) ?? []) {
      facts.add(match);
    }
  }
  return `## Goal\nbenchmark conversation\n## Critical Context\n${[...facts].join("\n")}`;
};

const SETTINGS: CompactionSettings = { enabled: true, reserveTokens: 100, keepRecentTokens: 150 };
const CONTEXT_WINDOW = 400;
const PADDING = "p".repeat(200);

interface BenchmarkResult {
  turns: number;
  compactions: number;
  rebuiltMessages: number;
  tokensBeforeLast: number;
  factsSurvived: number;
  totalFacts: number;
}

async function runBenchmark(turns: number): Promise<BenchmarkResult> {
  const repo = InMemorySessionRepository.create(`bench-${turns}`);
  let compactions = 0;
  let tokensBeforeLast = 0;

  for (let i = 0; i < turns; i += 1) {
    await repo.appendMessage(userTextMessage(`FACT: key-${i} = value-${i}\n${PADDING}`));
    await repo.appendMessage(assistantTextMessage(`reply-${i}\n${PADDING}`));
    const run = await maybeCompact(repo, CONTEXT_WINDOW, SETTINGS, factPreservingSummarizer);
    if (run) {
      compactions += 1;
      tokensBeforeLast = run.entry.tokensBefore;
    }
  }

  const rebuilt = rebuildContext(repo.branchEntries());
  const rebuiltText = JSON.stringify(rebuilt);
  const totalFacts = turns;
  const factsSurvived = Array.from({ length: turns }, (_, i) => i).filter((i) =>
    rebuiltText.includes(`FACT: key-${i} = value-${i}`),
  ).length;

  return {
    turns,
    compactions,
    rebuiltMessages: rebuilt.length,
    tokensBeforeLast,
    factsSurvived,
    totalFacts,
  };
}

async function benchmarkPart(): Promise<void> {
  console.log("\n第一部分：长任务 benchmark（faux 事实保留）");
  const results: BenchmarkResult[] = [];
  for (const turns of [10, 30, 50, 100]) {
    const result = await runBenchmark(turns);
    results.push(result);
    console.log(
      `  ${String(turns).padStart(3)} 轮：压缩 ${result.compactions} 次，` +
        `重建上下文 ${result.rebuiltMessages} 条消息，` +
        `FACT 存活 ${result.factsSurvived}/${result.totalFacts}`,
    );
  }

  for (const result of results) {
    assert(result.compactions > 0, `${result.turns} 轮触发了自动压缩`);
    assert(result.factsSurvived === result.totalFacts, `${result.turns} 轮全部 FACT 存活`);
    // 保留段预算 ≈ keepRecentTokens / 单消息 token；摘要 1 条 + 尾部消息，取 12 条硬上界
    assert(result.rebuiltMessages <= 12, `${result.turns} 轮重建消息数有上界（${result.rebuiltMessages} ≤ 12）`);
  }
  const hundred = results.find((r) => r.turns === 100)!;
  const ten = results.find((r) => r.turns === 10)!;
  assert(hundred.rebuiltMessages <= ten.rebuiltMessages + 2, "100 轮上下文规模与 10 轮同量级（压缩生效）");
  const lastReply = await lastTurnReplyCheck();
  assert(lastReply, "100 轮后最后一轮回复原文保留在尾部");
  assert(hundred.tokensBeforeLast > estimateContextTokens([]), "tokensBefore 记录了压缩前估算值");
  assert(rebuildContext([]).length === 0, "空仓库重建上下文为空");
}

async function lastTurnReplyCheck(): Promise<boolean> {
  const repo = InMemorySessionRepository.create("tail-check");
  for (let i = 0; i < 100; i += 1) {
    await repo.appendMessage(userTextMessage(`FACT: key-${i} = value-${i}\n${PADDING}`));
    await repo.appendMessage(assistantTextMessage(`reply-${i}\n${PADDING}`));
    await maybeCompact(repo, CONTEXT_WINDOW, SETTINGS, factPreservingSummarizer);
  }
  const rebuilt = rebuildContext(repo.branchEntries());
  const last = rebuilt[rebuilt.length - 1]!;
  return last.role === "assistant" && messageText(last).includes("reply-99");
}

async function capabilityPart(): Promise<void> {
  console.log("\n第二部分：G3 能力矩阵");

  // 1. CompactionEntry 引用完整性
  const repo = InMemorySessionRepository.create("cap-compaction");
  for (let i = 0; i < 8; i += 1) {
    await repo.appendMessage(userTextMessage(`FACT: k-${i}\n${PADDING}`));
    await repo.appendMessage(assistantTextMessage(`r-${i}\n${PADDING}`));
  }
  const before = repo.branchEntries().length;
  const run = await maybeCompact(repo, CONTEXT_WINDOW, SETTINGS, factPreservingSummarizer);
  assert(run !== undefined, "超阈值时 maybeCompact 返回压缩结果");
  assert(run?.entry.firstKeptEntryId === repo.getEntry(run.entry.firstKeptEntryId)?.id,
    "CompactionEntry.firstKeptEntryId 可解析");
  const rebuilt = rebuildContext(repo.branchEntries());
  assert(rebuilt[0]?.role === "user" && messageText(rebuilt[0]).startsWith(COMPACTION_SUMMARY_PREFIX),
    "重建上下文首条是压缩摘要 user 消息");
  assert(repo.branchEntries().length > before, "原始历史未被删除，压缩只追加标记条目");

  // 2. 分支摘要 + 文件操作累计
  const branchRepo = InMemorySessionRepository.create("cap-branch");
  const trunk = await branchRepo.appendMessage(userTextMessage("trunk"));
  await branchRepo.forkFrom(trunk.id);
  const assistant = assistantTextMessage("");
  assistant.content.push(toolCallBlock("write", { path: "/src/feature.ts" }));
  await branchRepo.appendMessage(assistant);
  await branchRepo.appendMessage(userTextMessage("branch work"));
  const navigation = await navigateWithSummary(
    branchRepo,
    trunk.id,
    async () => "branch summary text",
    { maxAttempts: 2, baseDelayMs: 1, sleep: async () => {} },
  );
  assert(navigation.summary?.modifiedFiles.includes("/src/feature.ts") === true,
    "分支摘要包含关键文件变更");
  assert(navigation.leaf.targetId === trunk.id, "导航后 leaf 回到目标条目");

  // 3. skills 加载与去重诊断
  class FakeSkillFs implements SkillFileSystem {
    readonly files = new Map<string, string>([
      ["/s/demo/SKILL.md", "---\nname: demo\ndescription: a demo skill\n---\nbody"],
    ]);
    readonly dirs = new Set<string>(["/s", "/s/demo"]);
    async listDirectory(path: string): Promise<Result<string[], FsError>> {
      if (!this.dirs.has(path)) {
        return err(fsError("not_found", "x", path));
      }
      return ok(["demo"]);
    }
    async readTextFile(path: string): Promise<Result<string, FsError>> {
      const v = this.files.get(path);
      return v === undefined ? err(fsError("not_found", "x", path)) : ok(v);
    }
    async isDirectory(path: string): Promise<boolean> {
      return this.dirs.has(path);
    }
    async pathExists(path: string): Promise<boolean> {
      return this.files.has(path) || this.dirs.has(path);
    }
  }
  const loaded = await loadSkills(new FakeSkillFs(), [{ path: "/s", label: "project" }]);
  assert(loaded.skills[0]?.name === "demo" && loaded.diagnostics.length === 0,
    "skills frontmatter 加载成功且无诊断");

  // 4. system prompt 组装：模板变量 + 工具段
  const prompt = await assembleSystemPrompt({
    basePrompt: "agent={{agent}}",
    variables: { agent: "pi" },
    tools: [{ name: "read", description: "reads", execute: async () => "" }],
    skills: [],
  });
  assert(prompt.includes("agent=pi") && prompt.includes("## Available tools"),
    "system prompt 模板替换并按需注入工具段");

  // 5. usage 预算：未知模型零成本告警
  const accumulator = new UsageAccumulator();
  accumulator.add("example/example-turbo", {
    input: 1_000_000, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 1_000_000,
  });
  accumulator.add("mystery/x", {
    input: 500, output: 500, cacheRead: 0, cacheWrite: 0, totalTokens: 1000,
  });
  const settled = accumulator.settle();
  assert(settled.unknownModels.includes("mystery/x") && settled.cost.total === 2,
    "已知模型按单价计费、未知模型降级 0 并告警");

  // 6. SQLite 后端重开一致
  const root = await mkdtemp(join(tmpdir(), "pi-agent-g3-"));
  try {
    const dbPath = join(root, "session.db");
    const db1 = new DatabaseSync(dbPath);
    const sqlite = SqliteSessionRepository.open(db1, {
      sessionId: "g3", cwd: root, idFactory: (() => { let n = 0; return () => `s${(n += 1)}`; })(),
    });
    await sqlite.appendMessage(userTextMessage("persist me"));
    db1.close();
    const reopened = SqliteSessionRepository.open(new DatabaseSync(dbPath), {
      sessionId: "g3", cwd: root,
    });
    assert(reopened.messagesOnBranch().length === 1 &&
      messageText(reopened.messagesOnBranch()[0]!).includes("persist me"),
      "SQLite 后端重开后消息完整");
  } finally {
    await rm(root, { recursive: true, force: true });
  }

  // 7. UTF-8 截断不产生替换符
  const truncated = truncateMiddle(`${"汉".repeat(200)}尾`, { maxBytes: 60 });
  assert(!truncated.content.includes("�") && truncated.truncated,
    "分层截断对多字节内容保持 UTF-8 合法");
}

async function main(): Promise<void> {
  console.log("G3 联验：上下文工程（D69-D72 交付物）");
  await benchmarkPart();
  await capabilityPart();

  if (failed > 0) {
    console.error(`\nG3 acceptance FAILED: ${failed} 项断言未通过（通过 ${passed} 项）`);
  } else {
    console.log(`\nG3 acceptance PASSED（${passed} 项断言，faux 离线零 token）`);
  }
}

void main();
