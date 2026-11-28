/**
 * D67 Demo：双后端一致性 + 10 万行命令输出的 spill 与截断实战（离线，零 token）。
 *
 * 运行：npm run demo:d067
 *
 * 第一幕：同一条消息流分别写 JSONL / SQLite，重开后逐条比对。
 * 第二幕：真实子进程打印 10 万行（含多字节行），验证
 *   1. 上下文展示被压到输出预算内，带显式省略标记，头尾内容都保留
 *   2. spill 文件保存完整 10 万行，一行不少
 *   3. 多字节内容全程无 U+FFFD
 *   4. 行级 head/tail 截断只给完整行
 * 全部断言通过则退出码 0，否则非零。时序数据只展示不断言。
 */

import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  JsonlSessionRepository,
  NodeSessionFileStore,
} from "../src/session/index.ts";
import { SqliteSessionRepository } from "../src/session/sqlite/sqlite-repository.ts";
import { NodeShellEnv } from "../src/tools/bash-tool.ts";
import {
  truncateHeadLines,
  truncateTailLines,
  utf8ByteLength,
} from "../src/tools/truncate.ts";
import { userTextMessage, assistantTextMessage } from "../src/ai/types.ts";
import type { AgentMessage } from "../src/agent/types.ts";

const LINE_COUNT = 100_000;
const BACKEND_MESSAGES = 200;

let failures = 0;

function check(label: string, condition: boolean, detail = ""): void {
  const mark = condition ? "✓" : "✗";
  console.log(`  ${mark} ${label}${detail ? `：${detail}` : ""}`);
  if (!condition) {
    failures += 1;
  }
}

function makeIdFactory(): () => string {
  let counter = 0;
  return () => `e${(counter += 1)}`;
}

async function actOneBackendConsistency(root: string): Promise<void> {
  console.log("\n第一幕：JSONL / SQLite 双后端一致性");
  const jsonlDir = join(root, "jsonl");
  const sqliteDir = join(root, "sqlite");
  await mkdir(jsonlDir);
  await mkdir(sqliteDir);

  const messages: AgentMessage[] = [];
  for (let i = 0; i < BACKEND_MESSAGES / 2; i += 1) {
    messages.push(userTextMessage(`问题 ${i}`));
    messages.push(assistantTextMessage(`回答 ${i}`));
  }

  const jsonlPath = join(jsonlDir, "session.jsonl");
  const jsonl = await JsonlSessionRepository.open(new NodeSessionFileStore(jsonlPath), {
    sessionId: "d067",
    cwd: root,
    idFactory: makeIdFactory(),
  });
  for (const message of messages) {
    await jsonl.appendMessage(message);
  }
  const jsonlReopened = await JsonlSessionRepository.open(
    new NodeSessionFileStore(jsonlPath),
    { sessionId: "d067", cwd: root, idFactory: makeIdFactory() },
  );

  const sqlitePath = join(sqliteDir, "session.db");
  const db = new DatabaseSync(sqlitePath);
  const sqlite = SqliteSessionRepository.open(db, {
    sessionId: "d067",
    cwd: root,
    idFactory: makeIdFactory(),
  });
  for (const message of messages) {
    await sqlite.appendMessage(message);
  }
  db.close();
  const sqliteReopened = SqliteSessionRepository.open(new DatabaseSync(sqlitePath), {
    sessionId: "d067",
    cwd: root,
    idFactory: makeIdFactory(),
  });

  check("条目数一致", jsonlReopened.length === sqliteReopened.length,
    `各 ${jsonlReopened.length} 条`);
  check("leaf 游标一致", jsonlReopened.getCurrentLeaf() === sqliteReopened.getCurrentLeaf());
  check(
    "transcript 逐条相等",
    JSON.stringify(jsonlReopened.messagesOnBranch()) ===
      JSON.stringify(sqliteReopened.messagesOnBranch()),
  );
}

async function actTwoSpillAndTruncation(): Promise<void> {
  console.log(`\n第二幕：真实命令输出 ${LINE_COUNT} 行的 spill 与分层截断`);
  // 每 1000 行插一行多字节内容，命令本身保持纯 ASCII 控制结构
  const command =
    `node -e "for(let i=0;i<${LINE_COUNT};i++){` +
    "process.stdout.write((i%1000===0?'第'+i+'行-中文标记 line-':'line-')+i+'\\n')}\"";

  const shell = new NodeShellEnv();
  const result = await shell.exec(command, { timeoutMs: 30_000, maxOutputBytes: 50_000 });
  if (!result.ok) {
    check("命令执行成功", false, result.error.message);
    return;
  }
  const value = result.value;
  check("命令退出码为 0", value.code === 0, `code=${value.code}`);
  check("截断标志置位", value.truncated === true);
  check("展示文本在 50KB 预算内", utf8ByteLength(value.stdout) <= 50_000,
    `${utf8ByteLength(value.stdout)} bytes`);
  check("省略标记显式可见", value.stdout.includes("bytes truncated"));
  check("头部内容保留", value.stdout.startsWith("第0行-中文标记 line-0"));
  check("尾部内容保留", value.stdout.includes(`line-${LINE_COUNT - 1}`));
  check("展示文本无 U+FFFD 替换符", !value.stdout.includes("�"));
  check("spill 文件已生成", typeof value.spillPath === "string");

  const onDisk = await readFile(value.spillPath!, "utf8");
  const diskLines = onDisk.split("\n").filter((line) => line.startsWith("line-") || line.startsWith("第"));
  check("spill 保存完整 10 万行", diskLines.length === LINE_COUNT,
    `实际 ${diskLines.length} 行`);
  check("spill 文件无 U+FFFD", !onDisk.includes("�"));
  check("spill 含首个多字节行", onDisk.includes("第0行-中文标记 line-0"));
  check("spill 含最后一行", onDisk.includes(`line-${LINE_COUNT - 1}`));

  // 行级截断演示：只保留完整行，标记里写明省略行数
  const head = truncateHeadLines(value.stdout, 3);
  const tail = truncateTailLines(value.stdout, 3);
  check("head 行截断只保留 3 个完整行", head.outputLines === 3 && head.truncated);
  check("tail 行截断只保留 3 个完整行", tail.outputLines === 3 && tail.truncated);
  check("行截断标记带行数", head.content.includes("lines truncated"));
  check("行截断不产生替换符", !head.content.includes("�") && !tail.content.includes("�"));

  console.log(`\n  展示文本前 200 字：\n  ${value.stdout.slice(0, 200).replaceAll("\n", "\n  ")}`);
  console.log(`\n  spill 路径：${value.spillPath}`);
}

async function main(): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "pi-agent-d067-"));
  try {
    await actOneBackendConsistency(root);
    await actTwoSpillAndTruncation();
    if (failures > 0) {
      process.exitCode = 1;
      console.error(`\nD67 FAILED: ${failures} 项断言未通过`);
    } else {
      console.log("\nD67 PASSED: 双后端一致，10 万行输出截断与 spill 全部符合预期");
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

void main();
