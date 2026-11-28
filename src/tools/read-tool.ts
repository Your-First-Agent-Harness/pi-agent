/**
 * D29：read 工具。
 *
 * PI 源码对照：packages/agent/src/harness/tools/read.ts、path-utils.ts。
 * 经 ExecutionEnv 读取，不直接碰 node:fs；输出带 1 起始行号，支持 offset/limit，
 * 有最大字节上限防止把超大文件灌进上下文。
 */

import type { AgentTool } from "../agent/types.ts";
import type { ExecutionEnv } from "./execution-env.ts";

const DEFAULT_LIMIT = 200;
const MAX_BYTES = 200_000;

export function createReadTool(env: ExecutionEnv): AgentTool {
  return {
    name: "read",
    description: "Read a UTF-8 text file with 1-based line numbers.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "file path" },
        offset: { type: "number", description: "1-based first line" },
        limit: { type: "number", description: "max lines to return" },
      },
      required: ["path"],
    },
    async execute(args) {
      const path = String(args.path);
      const result = await env.readTextFile(path);
      if (!result.ok) {
        throw new Error(`${result.error.kind}: ${result.error.message}`);
      }
      if (result.value.length > MAX_BYTES) {
        throw new Error(`file exceeds ${MAX_BYTES} bytes; use offset/limit`);
      }

      const lines = result.value.split("\n");
      const offset = typeof args.offset === "number" && args.offset > 0 ? args.offset : 1;
      const limit = typeof args.limit === "number" && args.limit > 0 ? args.limit : DEFAULT_LIMIT;
      const selected = lines.slice(offset - 1, offset - 1 + limit);
      const width = String(offset + selected.length - 1).length;

      return selected
        .map((line, index) => `${String(offset + index).padStart(width, " ")}\t${line}`)
        .join("\n");
    },
  };
}
