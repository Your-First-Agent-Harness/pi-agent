/**
 * D66 复盘基准：JSONL vs SQLite 两个会话后端的同负载对比（离线，零 token）。
 *
 * 运行：npm run demo:d066
 *
 * 同一份消息流（含多字节内容）分别写入两个后端，对比四个维度：
 *   1. 追加写入耗时（每条一次持久化）
 *   2. 重开重建耗时（JSONL 全文件解析 vs SQLite 全表加载）
 *   3. 分支读取耗时（messagesOnBranch 沿 parentId 回溯，重复 100 次取均值）
 *   4. 落盘体积
 *
 * 时序数字只作信息展示（机器相关，永不断言谁快）；退出码只由行为一致性决定：
 * 两个后端重建出的 transcript、条目数、leaf 游标必须逐条一致。
 */

import { mkdir, mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { performance } from "node:perf_hooks";
import {
  JsonlSessionRepository,
  NodeSessionFileStore,
} from "../src/session/index.ts";
import { SqliteSessionRepository } from "../src/session/sqlite/sqlite-repository.ts";
import { userTextMessage, assistantTextMessage } from "../src/ai/types.ts";
import type { AgentMessage } from "../src/agent/types.ts";

const MESSAGE_COUNT = 1000;
const READ_REPEATS = 100;

function makeMessages(): AgentMessage[] {
  const messages: AgentMessage[] = [];
  for (let i = 0; i < MESSAGE_COUNT; i += 1) {
    messages.push(userTextMessage(`第 ${i} 轮提问：benchmark-message-${i}`));
    messages.push(assistantTextMessage(`回答 ${i}：answer-${"甲".repeat(20)}`));
  }
  return messages;
}

function makeIdFactory(): () => string {
  let counter = 0;
  return () => `e${(counter += 1)}`;
}

const clock = (() => {
  let tick = 0;
  return () => new Date(Date.UTC(2027, 0, 22, 9, 0, (tick += 1) % 60, Math.floor(tick / 60) % 1000));
})();

interface BackendMetrics {
  name: string;
  appendMs: number;
  reopenMs: number;
  branchReadMs: number;
  fileBytes: number;
  entryCount: number;
  transcript: string;
  leaf: string | null;
}

async function runJsonl(root: string, messages: AgentMessage[]): Promise<BackendMetrics> {
  const path = join(root, "session.jsonl");
  const openRepo = async (): Promise<JsonlSessionRepository> =>
    JsonlSessionRepository.open(new NodeSessionFileStore(path), {
      sessionId: "bench",
      cwd: root,
      idFactory: makeIdFactory(),
      clock,
    });

  const repo = await openRepo();
  const appendStart = performance.now();
  for (const message of messages) {
    await repo.appendMessage(message);
  }
  const appendMs = performance.now() - appendStart;

  const reopenStart = performance.now();
  const reopened = await openRepo();
  const reopenMs = performance.now() - reopenStart;

  const readStart = performance.now();
  let transcript = "";
  for (let i = 0; i < READ_REPEATS; i += 1) {
    transcript = JSON.stringify(reopened.messagesOnBranch());
  }
  const branchReadMs = (performance.now() - readStart) / READ_REPEATS;

  return {
    name: "JSONL",
    appendMs,
    reopenMs,
    branchReadMs,
    fileBytes: await stat(path).then((s) => s.size),
    entryCount: reopened.length,
    transcript,
    leaf: reopened.getCurrentLeaf(),
  };
}

async function runSqlite(root: string, messages: AgentMessage[]): Promise<BackendMetrics> {
  const path = join(root, "session.db");
  const openRepo = (): SqliteSessionRepository =>
    SqliteSessionRepository.open(new DatabaseSync(path), {
      sessionId: "bench",
      cwd: root,
      idFactory: makeIdFactory(),
      clock,
    });

  const db = new DatabaseSync(path);
  const repo = SqliteSessionRepository.open(db, {
    sessionId: "bench",
    cwd: root,
    idFactory: makeIdFactory(),
    clock,
  });
  const appendStart = performance.now();
  for (const message of messages) {
    await repo.appendMessage(message);
  }
  const appendMs = performance.now() - appendStart;
  db.close();

  const reopenStart = performance.now();
  const reopened = openRepo();
  const reopenMs = performance.now() - reopenStart;

  const readStart = performance.now();
  let transcript = "";
  for (let i = 0; i < READ_REPEATS; i += 1) {
    transcript = JSON.stringify(reopened.messagesOnBranch());
  }
  const branchReadMs = (performance.now() - readStart) / READ_REPEATS;

  return {
    name: "SQLite",
    appendMs,
    reopenMs,
    branchReadMs,
    fileBytes: await stat(path).then((s) => s.size),
    entryCount: reopened.length,
    transcript,
    leaf: reopened.getCurrentLeaf(),
  };
}

function formatMs(value: number): string {
  return `${value.toFixed(2)}ms`;
}

function formatBytes(value: number): string {
  return value >= 1024 ? `${(value / 1024).toFixed(1)}KB` : `${value}B`;
}

function ratio(sqlite: number, jsonl: number): string {
  if (jsonl === 0) {
    return "—";
  }
  const factor = sqlite / jsonl;
  return `${factor.toFixed(2)}x`;
}

async function main(): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "pi-agent-d066-"));
  try {
    const messages = makeMessages();
    const jsonlDir = join(root, "jsonl");
    const sqliteDir = join(root, "sqlite");
    await mkdir(jsonlDir);
    await mkdir(sqliteDir);
    const jsonl = await runJsonl(jsonlDir, messages);
    const sqlite = await runSqlite(sqliteDir, messages);

    console.log(`\nD66 存储后端基准（${MESSAGE_COUNT * 2} 条消息，读取重复 ${READ_REPEATS} 次）\n`);
    console.log("维度                JSONL          SQLite         SQLite/JSONL");
    console.log("-".repeat(64));
    console.log(
      `追加写入            ${formatMs(jsonl.appendMs).padEnd(14)} ${formatMs(sqlite.appendMs).padEnd(14)} ${ratio(sqlite.appendMs, jsonl.appendMs)}`,
    );
    console.log(
      `重开重建            ${formatMs(jsonl.reopenMs).padEnd(14)} ${formatMs(sqlite.reopenMs).padEnd(14)} ${ratio(sqlite.reopenMs, jsonl.reopenMs)}`,
    );
    console.log(
      `分支读取(均值)      ${formatMs(jsonl.branchReadMs).padEnd(14)} ${formatMs(sqlite.branchReadMs).padEnd(14)} ${ratio(sqlite.branchReadMs, jsonl.branchReadMs)}`,
    );
    console.log(
      `落盘体积            ${formatBytes(jsonl.fileBytes).padEnd(14)} ${formatBytes(sqlite.fileBytes).padEnd(14)} ${ratio(sqlite.fileBytes, jsonl.fileBytes)}`,
    );

    const failures: string[] = [];
    if (jsonl.entryCount !== sqlite.entryCount) {
      failures.push(`条目数不一致：jsonl=${jsonl.entryCount} sqlite=${sqlite.entryCount}`);
    }
    if (jsonl.leaf !== sqlite.leaf) {
      failures.push(`leaf 游标不一致：jsonl=${jsonl.leaf} sqlite=${sqlite.leaf}`);
    }
    if (jsonl.transcript !== sqlite.transcript) {
      failures.push("重建 transcript 逐条比对不一致");
    }
    if (jsonl.transcript.split('"role"').length - 1 !== MESSAGE_COUNT * 2) {
      failures.push("transcript 消息数与写入数不符");
    }

    if (failures.length > 0) {
      process.exitCode = 1;
      console.error(`\nD66 FAILED: ${failures.join("；")}`);
    } else {
      console.log("\nD66 PASSED: 两后端条目数、leaf 游标与 transcript 完全一致（时序仅作参考）");
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

void main();
