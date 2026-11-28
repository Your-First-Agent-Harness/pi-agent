/**
 * D26：反馈归档脚本。
 *
 * 运行：node --import tsx scripts/d026-archive-feedback.ts [inbox.json]
 * 读取收件箱 JSON（默认 docs/feedback/inbox.json），渲染分组 Markdown，
 * 写到 docs/feedback/archive-<UTC date>.md；纯逻辑在 src/feedback/archive.ts 并有单测。
 */

import { readFile, writeFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import {
  type FeedbackEntry,
  renderFeedbackMarkdown,
} from "../src/feedback/archive.ts";

async function main(): Promise<void> {
  const inboxPath = process.argv[2] ?? "docs/feedback/inbox.json";
  const raw = await readFile(inboxPath, "utf8");
  const entries = JSON.parse(raw) as FeedbackEntry[];
  const archivedAt = new Date().toISOString().slice(0, 10);
  const outputPath = `docs/feedback/archive-${archivedAt}.md`;

  await mkdir(dirname(outputPath), { recursive: true });
  await writeFile(outputPath, renderFeedbackMarkdown(entries, archivedAt), "utf8");
  console.log(`[d026] archived ${entries.length} entries -> ${outputPath}`);
}

void main();
