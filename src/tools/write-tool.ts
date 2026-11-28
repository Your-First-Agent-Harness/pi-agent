/**
 * D30：write 工具。
 *
 * PI 源码对照：packages/agent/src/harness/tools/write.ts。
 * 默认新建不覆盖；路径先过 path-guard；写入经 ExecutionEnv，工具不直接碰 fs。
 */

import type { AgentTool } from "../agent/types.ts";
import type { ExecutionEnv } from "./execution-env.ts";
import { resolveWithin } from "./path-guard.ts";

export function createWriteTool(env: ExecutionEnv, root: string): AgentTool {
  return {
    name: "write",
    description: "Create a new UTF-8 text file inside the workspace.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string" },
        content: { type: "string" },
        overwrite: { type: "boolean" },
      },
      required: ["path", "content"],
    },
    async execute(args) {
      const target = String(args.path);
      const guarded = resolveWithin(root, target);
      if (!guarded.ok) {
        throw new Error(`${guarded.error.kind}: ${guarded.error.message}`);
      }

      const result = await env.writeTextFile(guarded.value, String(args.content), {
        overwrite: args.overwrite === true,
        ensureParent: true,
      });
      if (!result.ok) {
        throw new Error(`${result.error.kind}: ${result.error.message}`);
      }
      return `wrote ${target}`;
    },
  };
}
