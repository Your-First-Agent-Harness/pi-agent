/**
 * D34：edit 工具。
 *
 * 经 ExecutionEnv 读取与写回，路径先过 path-guard；写回使用 overwrite，
 * 因为编辑语义本身就是替换已存在文件。
 */

import type { AgentTool } from "../agent/types.ts";
import type { ExecutionEnv } from "./execution-env.ts";
import {
  createUnifiedDiff,
  replaceOnce,
} from "./edit-diff.ts";
import { resolveWithin } from "./path-guard.ts";

export function createEditTool(env: ExecutionEnv, root: string): AgentTool {
  return {
    name: "edit",
    description: "Replace a unique string in a text file and return a unified diff.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string" },
        oldString: { type: "string" },
        newString: { type: "string" },
      },
      required: ["path", "oldString", "newString"],
    },
    async execute(args) {
      const target = String(args.path);
      const guarded = resolveWithin(root, target);
      if (!guarded.ok) {
        throw new Error(`${guarded.error.kind}: ${guarded.error.message}`);
      }

      const read = await env.readTextFile(guarded.value);
      if (!read.ok) {
        throw new Error(`${read.error.kind}: ${read.error.message}`);
      }
      const updated = replaceOnce(read.value, String(args.oldString), String(args.newString));
      const write = await env.writeTextFile(guarded.value, updated, { overwrite: true });
      if (!write.ok) {
        throw new Error(`${write.error.kind}: ${write.error.message}`);
      }
      return createUnifiedDiff(target, read.value, updated);
    },
  };
}
