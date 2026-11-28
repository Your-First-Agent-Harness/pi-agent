/**
 * D59：崩溃注入恢复。
 *
 * 场景：SIGKILL 发生在一次 append 写中途，JSONL 最后一行是不完整 JSON。
 * 条目按「整行 append」写入，因此最多只有一条未提交尾部；
 * 中间行损坏属于真正的文件破坏，不能静默丢弃。
 */

import { parseSessionFile } from "./parse.ts";
import { SessionError } from "./types.ts";

export interface RecoveryResult {
  /** 去掉未提交尾部后、可严格解析的文件文本。 */
  text: string;
  recovered: boolean;
  droppedLines: number;
  droppedContent: string;
}

export function recoverSessionText(text: string): RecoveryResult {
  if (text.trim() === "") {
    throw new SessionError("invalid_session", "cannot recover an empty session file");
  }
  const lines = text.split("\n");
  const trailingEmpty = lines[lines.length - 1] === "";
  if (trailingEmpty) {
    lines.pop();
  }

  // header 不可恢复：没有头部就没有会话身份
  parseSessionFile(lines.slice(0, 1).join("\n"));

  for (let index = 1; index < lines.length; index += 1) {
    const line = lines[index]!;
    if (line.trim() === "" || !isParseable(line)) {
      const isLast = index === lines.length - 1;
      if (!isLast) {
        throw new SessionError(
          "invalid_session",
          "corruption detected before the last line; refusing to drop committed entries",
          index + 1,
        );
      }
      const kept = lines.slice(0, index);
      return {
        text: `${kept.join("\n")}\n`,
        recovered: true,
        droppedLines: 1,
        droppedContent: line,
      };
    }
  }

  return {
    text: `${lines.join("\n")}\n`,
    recovered: false,
    droppedLines: 0,
    droppedContent: "",
  };
}

function isParseable(line: string): boolean {
  try {
    JSON.parse(line);
    return true;
  } catch {
    return false;
  }
}
