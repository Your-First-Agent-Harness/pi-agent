/**
 * D65：分层截断与 shell output spill 的纯函数核心。
 *
 * PI 源码对照：packages/agent/src/harness/utils/truncate.ts、utils/shell-output.ts。
 * 教学版取舍：
 * - 全部按 UTF-8 字节算账（上下文预算按 token，字节是离 token 最近的可确定性口径）
 * - 只使用 Web 全局 TextEncoder/TextDecoder，不 import node:fs，spill 落盘经 SpillWriter 注入
 * - 分层截断 = 头部保留 + 显式省略标记 + 尾部保留，多字节字符永远不在中间被切开
 */

import { err, ok, type FsError, type Result } from "./result.ts";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** UTF-8 字节长度；ASCII 与多字节混排时不能用 string.length 代替。 */
export function utf8ByteLength(text: string): number {
  return encoder.encode(text).byteLength;
}

/**
 * 按 UTF-8 字节区间安全切片：落点撞在多字节字符中间时，
 * 起点向后、终点向前退到字符边界，保证结果是合法 Unicode，不产生替换符。
 */
export function sliceUtf8(text: string, startByte: number, endByte?: number): string {
  const bytes = encoder.encode(text);
  let start = Math.max(0, Math.min(startByte, bytes.byteLength));
  const end = Math.max(start, Math.min(endByte ?? bytes.byteLength, bytes.byteLength));
  // 起点落在续字节（0x80-0xBF）上：前进到下一个字符边界，丢半个字符而不是拼出替换符
  while (start < end && isContinuation(bytes[start]!)) {
    start += 1;
  }
  let stop = end;
  if (stop > start) {
    const last = bytes[stop - 1]!;
    if (isContinuation(last)) {
      // 回溯到本字符的 lead byte，再用原始终点判断字符是否完整
      let leadAt = stop - 1;
      while (leadAt > start && isContinuation(bytes[leadAt]!)) {
        leadAt -= 1;
      }
      const expected = utf8CharacterSize(bytes[leadAt]!);
      stop = end - leadAt === expected ? end : leadAt;
    } else if (last >= 0x80) {
      // 多字节字符的 lead 被切下、续字节一个都没带上：丢掉这个 lead
      stop -= 1;
    }
  }
  return decoder.decode(bytes.subarray(start, stop));
}

function isContinuation(byte: number): boolean {
  return (byte & 0xc0) === 0x80;
}

/** UTF-8 lead byte 声明的字符总字节数（TextEncoder 产出的序列保证合法）。 */
function utf8CharacterSize(lead: number): number {
  if (lead >= 0xf0) {
    return 4;
  }
  if (lead >= 0xe0) {
    return 3;
  }
  return 2;
}

/** 显式省略标记：截断处必须让人看得出「中间丢了多少字节」。 */
export function omissionMarker(omittedBytes: number): string {
  return `\n... [${omittedBytes} bytes truncated] ...\n`;
}

export interface MiddleTruncateOptions {
  /** 展示内容的总字节预算（含标记）。 */
  maxBytes: number;
  /** 头部保留字节数；缺省与尾部平分扣除标记后的预算。 */
  headBytes?: number;
  tailBytes?: number;
}

export interface TruncationOutcome {
  content: string;
  truncated: boolean;
  totalBytes: number;
  outputBytes: number;
  omittedBytes: number;
}

/**
 * 分层截断：保留头、尾两段，中间用显式标记替代。
 * 返回内容保证 outputBytes <= maxBytes 且 UTF-8 合法。
 */
export function truncateMiddle(text: string, options: MiddleTruncateOptions): TruncationOutcome {
  const totalBytes = utf8ByteLength(text);
  const { maxBytes } = options;
  if (maxBytes <= 0) {
    throw new Error("truncateMiddle: maxBytes must be positive");
  }
  if (totalBytes <= maxBytes) {
    return {
      content: text,
      truncated: false,
      totalBytes,
      outputBytes: totalBytes,
      omittedBytes: 0,
    };
  }

  // 预算小到连省略标记本身都放不下：退化为标记的 UTF-8 安全切片，绝不抛异常
  const fullMarker = omissionMarker(totalBytes);
  if (utf8ByteLength(fullMarker) >= maxBytes) {
    const fallback = sliceUtf8(fullMarker, 0, maxBytes);
    return {
      content: fallback,
      truncated: true,
      totalBytes,
      outputBytes: utf8ByteLength(fallback),
      omittedBytes: totalBytes,
    };
  }

  // 先用总量估一个标记，切完再按真实省略量重算；数字变长导致超预算就缩尾部重来
  let headBudget = options.headBytes ?? 0;
  let tailBudget = options.tailBytes ?? 0;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const estimatedMarker = omissionMarker(totalBytes);
    const keptBudget = maxBytes - utf8ByteLength(estimatedMarker);
    if (headBudget <= 0 && tailBudget <= 0) {
      headBudget = Math.floor(keptBudget / 2);
      tailBudget = keptBudget - headBudget;
    } else if (options.headBytes === undefined || options.tailBytes === undefined) {
      // 只指定一侧时，另一侧吃掉剩余预算
      headBudget = options.headBytes ?? Math.max(0, keptBudget - tailBudget);
      tailBudget = options.tailBytes ?? Math.max(0, keptBudget - headBudget);
    }
    if (headBudget < 0 || tailBudget < 0 || headBudget + tailBudget > keptBudget) {
      throw new Error("truncateMiddle: head/tail budgets exceed maxBytes after marker");
    }

    const head = sliceUtf8(text, 0, headBudget);
    const tail = sliceUtf8(text, totalBytes - tailBudget, totalBytes);
    const omittedBytes = totalBytes - utf8ByteLength(head) - utf8ByteLength(tail);
    const marker = omissionMarker(omittedBytes);
    const content = `${head}${marker}${tail}`;
    const outputBytes = utf8ByteLength(content);
    if (outputBytes <= maxBytes) {
      return { content, truncated: true, totalBytes, outputBytes, omittedBytes };
    }
    // 标记数字比预估长：把超出量从尾部预算扣掉再试一次
    tailBudget = Math.max(0, tailBudget - (outputBytes - maxBytes));
    headBudget = Math.min(headBudget, Math.max(0, maxBytes - utf8ByteLength(marker) - tailBudget));
  }
  // 三次仍超预算（理论上只有 maxBytes 小到放不下标记本身）：退化为只放标记
  const marker = omissionMarker(totalBytes);
  const fallback = marker.length > maxBytes ? sliceUtf8(marker, 0, maxBytes) : marker;
  return {
    content: fallback,
    truncated: true,
    totalBytes,
    outputBytes: utf8ByteLength(fallback),
    omittedBytes: totalBytes,
  };
}

export interface LineTruncationOutcome extends TruncationOutcome {
  totalLines: number;
  outputLines: number;
}

function splitLines(text: string): string[] {
  if (text.length === 0) {
    return [];
  }
  const lines = text.split("\n");
  if (text.endsWith("\n")) {
    lines.pop();
  }
  return lines;
}

function lineMarker(omittedLines: number, totalLines: number): string {
  return `... [${omittedLines} of ${totalLines} lines truncated] ...`;
}

/** 行级头部截断：只保留前 maxLines 行完整行，绝不返回半行。 */
export function truncateHeadLines(text: string, maxLines: number): LineTruncationOutcome {
  const lines = splitLines(text);
  const totalBytes = utf8ByteLength(text);
  if (lines.length <= maxLines) {
    return {
      content: text,
      truncated: false,
      totalBytes,
      outputBytes: totalBytes,
      omittedBytes: 0,
      totalLines: lines.length,
      outputLines: lines.length,
    };
  }
  const kept = lines.slice(0, maxLines);
  const content = `${kept.join("\n")}\n${lineMarker(lines.length - maxLines, lines.length)}`;
  return {
    content,
    truncated: true,
    totalBytes,
    outputBytes: utf8ByteLength(content),
    omittedBytes: totalBytes - utf8ByteLength(kept.join("\n")),
    totalLines: lines.length,
    outputLines: maxLines,
  };
}

/** 行级尾部截断：只保留最后 maxLines 行完整行，适合命令错误信息在结尾的场景。 */
export function truncateTailLines(text: string, maxLines: number): LineTruncationOutcome {
  const lines = splitLines(text);
  const totalBytes = utf8ByteLength(text);
  if (lines.length <= maxLines) {
    return {
      content: text,
      truncated: false,
      totalBytes,
      outputBytes: totalBytes,
      omittedBytes: 0,
      totalLines: lines.length,
      outputLines: lines.length,
    };
  }
  const kept = lines.slice(lines.length - maxLines);
  const content = `${lineMarker(lines.length - maxLines, lines.length)}\n${kept.join("\n")}`;
  return {
    content,
    truncated: true,
    totalBytes,
    outputBytes: utf8ByteLength(content),
    omittedBytes: totalBytes - utf8ByteLength(kept.join("\n")),
    totalLines: lines.length,
    outputLines: maxLines,
  };
}

/**
 * Spill 落盘接缝：纯模块不碰 node:fs，Node 适配器（NodeShellEnv）实现本接口，
 * 测试可以用假写入器离线验证。
 */
export interface SpillWriter {
  /** 写入完整内容，返回可供引用的路径或标识。 */
  write(content: string): Promise<Result<string, FsError>>;
}

export interface BoundedOutput {
  /** 进入上下文的展示文本（截断后），未超限时等于原文。 */
  display: string;
  truncated: boolean;
  /** 完整内容的 spill 引用；未超限或写入失败时缺省。 */
  spillPath?: string;
  omittedBytes: number;
  totalBytes: number;
}

/**
 * 大输出的统一入口：预算内原样返回；超预算走分层截断并把完整内容交给 SpillWriter，
 * 展示文本末尾追加显式文件引用。写入失败返回错误，绝不假装已经落盘。
 */
export async function spillIfNeeded(
  writer: SpillWriter,
  content: string,
  options: MiddleTruncateOptions,
): Promise<Result<BoundedOutput, FsError>> {
  const totalBytes = utf8ByteLength(content);
  if (totalBytes <= options.maxBytes) {
    return ok({ display: content, truncated: false, omittedBytes: 0, totalBytes });
  }
  const middle = truncateMiddle(content, options);
  const written = await writer.write(content);
  if (!written.ok) {
    return err(written.error);
  }
  const display = `${middle.content}\nfull output written to: ${written.value}`;
  return ok({
    display,
    truncated: true,
    spillPath: written.value,
    omittedBytes: middle.omittedBytes,
    totalBytes,
  });
}
