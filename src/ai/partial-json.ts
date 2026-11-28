/**
 * D9：流式 partial JSON 解析。
 *
 * PI 源码对照：packages/ai/src/utils/json-parse.ts（PI 额外依赖 partial-json npm 包）。
 * 本项目零运行时依赖，用「字符串修复 + 结构补全 + 标准 JSON.parse」三步实现等价能力：
 * 1. repairJson：转义字符串里的裸控制字符、补全非法转义与悬空反斜杠
 * 2. completePartialJson：状态机扫描，为未闭合的字符串/对象/数组/键补结构
 * 3. parseStreamingJson：尽力解析，任何残余失败回退空对象，绝不抛错
 */

const VALID_JSON_ESCAPES = new Set(['"', "\\", "/", "b", "f", "n", "r", "t", "u"]);

function isControlCharacter(char: string): boolean {
  const codePoint = char.codePointAt(0);
  return codePoint !== undefined && codePoint >= 0x00 && codePoint <= 0x1f;
}

function escapeControlCharacter(char: string): string {
  switch (char) {
    case "\b":
      return "\\b";
    case "\f":
      return "\\f";
    case "\n":
      return "\\n";
    case "\r":
      return "\\r";
    case "\t":
      return "\\t";
    default:
      return `\\u${char.codePointAt(0)?.toString(16).padStart(4, "0") ?? "0000"}`;
  }
}

/**
 * 修复 JSON 字符串字面量：
 * - 字符串内裸控制字符转义
 * - 非法转义（如 \x）补成 \\x
 * - 末尾悬空反斜杠补成双反斜杠
 * 与 PI 的 repairJson 同语义，便于对照阅读。
 */
export function repairJson(json: string): string {
  let repaired = "";
  let inString = false;

  for (let index = 0; index < json.length; index += 1) {
    const char = json[index];
    if (char === undefined) {
      continue;
    }

    if (!inString) {
      repaired += char;
      if (char === '"') {
        inString = true;
      }
      continue;
    }

    if (char === '"') {
      repaired += char;
      inString = false;
      continue;
    }

    if (char === "\\") {
      const nextChar = json[index + 1];
      if (nextChar === undefined) {
        repaired += "\\\\";
        continue;
      }
      if (nextChar === "u") {
        const unicodeDigits = json.slice(index + 2, index + 6);
        if (/^[0-9a-fA-F]{4}$/.test(unicodeDigits)) {
          repaired += `\\u${unicodeDigits}`;
          index += 5;
          continue;
        }
      }
      if (VALID_JSON_ESCAPES.has(nextChar)) {
        repaired += `\\${nextChar}`;
        index += 1;
        continue;
      }
      repaired += "\\\\";
      continue;
    }

    repaired += isControlCharacter(char) ? escapeControlCharacter(char) : char;
  }

  return repaired;
}

/**
 * 为截断的 JSON 补全结构，返回可被 JSON.parse 接受的字符串。
 * 处理：未闭合字符串、悬空键（{"a" → {"a":null）、缺值（{"a": → null）、
 * 尾逗号、未闭合对象/数组、半截字面量（tru → true）。
 */
export function completePartialJson(input: string): string {
  let out = "";
  const stack: Array<"{" | "["> = [];
  let inString = false;
  /** 对象内当前字符串是键还是值：栈顶为 { 且不在值位置时为键。 */
  let stringIsKey = false;
  /** 刚读完键字符串、等待冒号。 */
  let pendingKey = false;
  /** 冒号后等待值。 */
  let pendingValue = false;

  for (let index = 0; index < input.length; index += 1) {
    const char = input[index];
    if (char === undefined) {
      continue;
    }

    if (inString) {
      if (char === "\\") {
        const next = input[index + 1];
        if (next === undefined) {
          // 悬空反斜杠：补成转义对，收尾引号才能正常闭合
          out += "\\\\";
        } else {
          // 转义对原样保留，下一个字符跳过处理
          out += char + next;
          index += 1;
        }
        continue;
      }
      out += char;
      if (char === '"') {
        inString = false;
        if (stringIsKey) {
          pendingKey = true;
        }
      }
      continue;
    }

    switch (char) {
      case '"':
        inString = true;
        stringIsKey = stack[stack.length - 1] === "{" && !pendingValue;
        // 值字符串开始即消费 pendingValue；不能靠值字符复位，
        // 否则未闭合字符串在结尾会被误判为「缺值」
        if (!stringIsKey) {
          pendingValue = false;
        }
        out += char;
        break;
      case "{":
      case "[":
        stack.push(char);
        pendingKey = false;
        pendingValue = false;
        out += char;
        break;
      case "}":
      case "]": {
        const opener = stack.pop();
        if (opener !== undefined) {
          pendingKey = false;
          pendingValue = false;
          out += char;
        }
        break;
      }
      case ":":
        pendingKey = false;
        pendingValue = true;
        out += char;
        break;
      case ",":
        pendingKey = false;
        pendingValue = false;
        out += char;
        break;
      default:
        // 空白与值字符原样输出；pendingValue 由后续结构变化复位
        out += char;
        if (!/\s/.test(char)) {
          pendingValue = false;
        }
    }
  }

  // 未闭合字符串：悬空反斜杠已在扫描中补全，这里只补引号
  if (inString) {
    out += '"';
    if (stringIsKey) {
      pendingKey = true;
    }
  }

  if (pendingKey) {
    out += ":null";
  } else if (pendingValue) {
    out += "null";
  }

  // 逆序关闭容器，每个容器关闭前剥掉尾逗号与空白
  while (stack.length > 0) {
    const closer = stack.pop();
    out = out.replace(/[\s,]+$/, "");
    out += closer === "{" ? "}" : "]";
  }

  // 容器外的半截字面量
  const trimmed = out.trim();
  if (stack.length === 0 && !trimmed.startsWith("{") && !trimmed.startsWith("[")) {
    if ("true".startsWith(trimmed) && trimmed.length > 0) {
      return "true";
    }
    if ("false".startsWith(trimmed) && trimmed.length > 0) {
      return "false";
    }
    if ("null".startsWith(trimmed) && trimmed.length > 0) {
      return "null";
    }
  }

  return out;
}

/**
 * 流式场景的尽力解析：永远不抛错。
 * 顺序：标准解析 → 修复后解析 → 修复 + 结构补全后解析 → 空对象。
 * 工具参数在流中必然是对象，失败回退 {} 与 PI 语义一致。
 */
export function parseStreamingJson<T = Record<string, unknown>>(
  partialJson: string | undefined,
): T {
  if (!partialJson || partialJson.trim() === "") {
    return {} as T;
  }

  try {
    return JSON.parse(partialJson) as T;
  } catch {
    // 继续尝试修复路径
  }

  const repaired = repairJson(partialJson);
  try {
    return JSON.parse(repaired) as T;
  } catch {
    // 继续尝试结构补全
  }

  try {
    const completed = completePartialJson(repaired);
    return (JSON.parse(completed) ?? {}) as T;
  } catch {
    return {} as T;
  }
}
