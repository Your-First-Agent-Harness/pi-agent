/**
 * D60 Demo：杀进程五次，记忆没丢（离线，零 token）。
 *
 * 运行：npm run demo:d060
 *
 * JSONL 按整行 append，SIGKILL 的磁盘后果等价于「最后一行被截断」。
 * 本脚本在真实临时文件上的五个写入阶段制造截断，每次都：
 *   1. JsonlSessionRepository.recover 修复并重开
 *   2. 断言 leaf 游标、parentId 链、分支 transcript 与预期一致
 *   3. 继续追加写入，验证仓库在恢复后仍可正常工作
 *
 * 五项不变量全部满足则退出码 0，否则非零。
 */

import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  JsonlSessionRepository,
  NodeSessionFileStore,
  SessionError,
} from "../src/session/index.ts";
import { userTextMessage } from "../src/ai/types.ts";

let counter = 0;
const idFactory = (): string => `e${(counter += 1)}`;
const clock = (): Date => new Date(Date.UTC(2027, 0, 21, 10, counter));

interface CrashScenario {
  name: string;
  expectedMessages: number;
  expectRecovery: boolean;
}

async function main(): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "pi-agent-d060-"));
  const file = join(root, "session.jsonl");
  const scenarios: CrashScenario[] = [
    { name: "崩溃 1：首条消息写一半", expectedMessages: 0, expectRecovery: true },
    { name: "崩溃 2：leaf 条目写一半", expectedMessages: 1, expectRecovery: true },
    { name: "崩溃 3：分叉后新分支消息写一半", expectedMessages: 2, expectRecovery: true },
    { name: "崩溃 4：无损坏的健康重开", expectedMessages: 2, expectRecovery: false },
    { name: "崩溃 5：连续写入后末行截断", expectedMessages: 3, expectRecovery: true },
  ];
  const evidence: string[] = [];

  try {
    const store = new NodeSessionFileStore(file);

    // 崩溃 1：建仓 + 首条消息后截断
    let repo = await JsonlSessionRepository.open(store, { sessionId: "crash", cwd: root, idFactory, clock });
    await repo.appendMessage(userTextMessage("m1"));
    await truncateLastLine(file, 12);
    let result = await JsonlSessionRepository.recover(store, { sessionId: "crash", cwd: root, idFactory, clock });
    evidence.push(check(scenarios[0]!, result.recovery.recovered, result.recovery.droppedLines === 1));
    assertInvariants(result.repo, scenarios[0]!.expectedMessages);

    // 崩溃 2：补写消息 + leaf 写到一半
    repo = result.repo;
    await repo.appendMessage(userTextMessage("m2"));
    await repo.setLeaf(null);
    await truncateLastLine(file, 8);
    result = await JsonlSessionRepository.recover(store, { sessionId: "crash", cwd: root, idFactory, clock });
    evidence.push(check(scenarios[1]!, result.recovery.recovered, result.recovery.droppedLines === 1));
    // m1 在崩溃 1 已作为未提交尾部丢弃；截断的 leaf 被移除后，隐式 leaf 回到 m2
    assertInvariants(result.repo, 1);
    expect(result.repo.allEntries.filter((entry) => entry.type === "message").length, 1, "崩溃 2 消息条目总数");

    // 崩溃 3：从 m1 分叉，新分支消息截断
    repo = result.repo;
    const m1 = repo.allEntries.find((entry) => entry.type === "message")!;
    await repo.forkFrom(m1.id);
    await repo.appendMessage(userTextMessage("m3 on branch"));
    await truncateLastLine(file, 20);
    result = await JsonlSessionRepository.recover(store, { sessionId: "crash", cwd: root, idFactory, clock });
    evidence.push(check(scenarios[2]!, result.recovery.recovered, result.recovery.droppedLines === 1));
    // 当前分支 = m1（m3 被截断丢弃）
    expect(result.repo.messagesOnBranch().length, 1, "崩溃 3 当前分支消息数");

    // 崩溃 4：健康文件重开，recover 必须是 no-op
    repo = result.repo;
    await repo.appendMessage(userTextMessage("m4"));
    result = await JsonlSessionRepository.recover(store, { sessionId: "crash", cwd: root, idFactory, clock });
    evidence.push(check(scenarios[3]!, result.recovery.recovered, result.recovery.droppedLines === 0));
    assertInvariants(result.repo, 2);

    // 崩溃 5：再写两条后截断末行
    repo = result.repo;
    await repo.appendMessage(userTextMessage("m5"));
    await repo.appendMessage(userTextMessage("m6"));
    await truncateLastLine(file, 5);
    result = await JsonlSessionRepository.recover(store, { sessionId: "crash", cwd: root, idFactory, clock });
    evidence.push(check(scenarios[4]!, result.recovery.recovered, result.recovery.droppedLines === 1));
    assertInvariants(result.repo, 3);

    // 恢复后仓库必须能继续工作：先记录 append 前的 leaf，新消息必须挂在它下面
    const leafBeforeAppend = result.repo.getCurrentLeaf();
    const after = await result.repo.appendMessage(userTextMessage("after five crashes"));
    expect(after.parentId, leafBeforeAppend, "恢复后新消息挂在当前 leaf 下");

    // 中间行损坏必须拒绝恢复（安全网抽查）
    const raw = await readFile(file, "utf8");
    const lines = raw.trim().split("\n");
    lines[2] = "{deliberate-middle-corruption}";
    await writeFile(file, `${lines.join("\n")}\n`, "utf8");
    let refused = false;
    try {
      await JsonlSessionRepository.recover(store, { sessionId: "crash", cwd: root, idFactory, clock });
    } catch (error) {
      refused = error instanceof SessionError && error.line === 3;
    }
    evidence.push(refused ? "✓ 中间行损坏被拒绝且带行号" : "✗ 中间行损坏未被拒绝");

    console.log(evidence.join("\n"));
    const failed = evidence.filter((line) => line.startsWith("✗")).length;
    if (failed > 0) {
      process.exitCode = 1;
      console.error(`\nD60 FAILED: ${failed} invariant(s) violated`);
    } else {
      console.log("\nD60 PASSED: 五次崩溃后 leaf、条目链与 transcript 全部一致");
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

/**
 * 模拟 SIGKILL：只损坏最后一行（从末尾移除 removeChars 个字符），
 * 保证所有已完整落盘的行不受影响——这正是整行 append 的崩溃边界。
 */
async function truncateLastLine(path: string, removeChars: number): Promise<void> {
  const raw = await readFile(path, "utf8");
  const trimmed = raw.replace(/\n$/, "");
  const lastNewline = trimmed.lastIndexOf("\n");
  const prefix = lastNewline === -1 ? "" : `${trimmed.slice(0, lastNewline + 1)}`;
  const lastLine = lastNewline === -1 ? trimmed : trimmed.slice(lastNewline + 1);
  const damaged = lastLine.slice(0, Math.max(1, lastLine.length - removeChars));
  await writeFile(path, prefix + damaged, "utf8");
}

function check(scenario: CrashScenario, recovered: boolean, droppedOne: boolean): string {
  const ok = recovered === scenario.expectRecovery && (scenario.expectRecovery ? droppedOne : true);
  return `${ok ? "✓" : "✗"} ${scenario.name}（recovered=${String(recovered)}）`;
}

function assertInvariants(repo: JsonlSessionRepository, expectedMessages: number): void {
  const messages = repo.messagesOnBranch();
  expect(messages.length, expectedMessages, "分支 transcript 消息数");
  // parentId 链可完整回溯（entriesOnBranch 内部已做悬空/环检测，能返回即通过）
  const walked = repo.entriesOnBranch();
  expect(walked.length, expectedMessages, "回溯条目数与消息数一致");
}

function expect(actual: unknown, expected: unknown, label: string): void {
  if (actual !== expected) {
    throw new Error(`${label}: expected ${String(expected)}, got ${String(actual)}`);
  }
}

void main();
