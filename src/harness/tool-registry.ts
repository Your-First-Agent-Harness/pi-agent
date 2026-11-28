/**
 * D48：工具注册表与 active 工具白名单。
 *
 * PI 源码对照：packages/agent/src/harness/agent-harness.ts 的 tools/activeToolNames
 * 字段（194-195 行）、setTools/applyTools（990-1024 行）、setActiveTools、
 * validateUniqueNames/validateToolNames（542-552 行）与 active_tools_change
 * 持久化条目（563-564 行）。
 *
 * 教学版资源隔离的落点：
 * - 每个会话持有自己的 ToolRegistry 实例，白名单是运行期数据，可随会话分支变化
 * - 工具对象本身无状态、按名共享；每会话的可变状态只存在注册表与 harness 状态里
 * - getActiveTools() 在使用时按名解析并返回新数组，调用方拿到后不受后续 setActiveTools 影响
 * - 每次成功变更追加 ActiveToolsChange 条目（D55 起由 SessionPersister 落 JSONL）
 */

import type { AgentTool } from "../agent/types.ts";
import { HarnessError } from "./phase.ts";

export interface ActiveToolsChange {
  type: "active_tools_change";
  activeToolNames: string[];
  previousToolNames: string[];
  at: number;
}

export interface ToolRegistryOptions {
  tools: AgentTool[];
  /** 缺省全部激活；显式给出时必须是已注册工具名的无重复子集。 */
  activeToolNames?: string[];
  clock?: () => number;
}

export class ToolRegistry {
  private tools: Map<string, AgentTool>;
  private active: string[];
  private readonly changeLog: ActiveToolsChange[] = [];
  private readonly clock: () => number;

  constructor(options: ToolRegistryOptions) {
    this.clock = options.clock ?? Date.now;
    const registered = new Map(options.tools.map((tool) => [tool.name, tool]));
    validateUniqueNames(options.tools.map((tool) => tool.name), "Duplicate tool name(s)");
    const active = options.activeToolNames
      ? [...options.activeToolNames]
      : options.tools.map((tool) => tool.name);
    validateUniqueNames(active, "Duplicate active tool name(s)");
    validateKnownNames(active, registered);
    this.tools = registered;
    this.active = active;
  }

  get toolNames(): string[] {
    return [...this.tools.keys()];
  }

  get activeToolNames(): string[] {
    return [...this.active];
  }

  /** 变更流水的防御拷贝；D55 的会话仓库按这个形状持久化。 */
  get changes(): ActiveToolsChange[] {
    return this.changeLog.map((entry) => ({
      ...entry,
      activeToolNames: [...entry.activeToolNames],
      previousToolNames: [...entry.previousToolNames],
    }));
  }

  /** 整体替换注册表；activeToolNames 缺省时沿用旧白名单与新注册表的交集校验。 */
  setTools(tools: AgentTool[], activeToolNames?: string[]): void {
    const nextTools = new Map(tools.map((tool) => [tool.name, tool]));
    validateUniqueNames(tools.map((tool) => tool.name), "Duplicate tool name(s)");
    const nextActive = activeToolNames ? [...activeToolNames] : this.active;
    validateUniqueNames(nextActive, "Duplicate active tool name(s)");
    validateKnownNames(nextActive, nextTools);
    this.commit(nextActive, nextTools);
  }

  /** 只换白名单，注册表不动；未知/重复名拒绝且不改变现有状态。 */
  setActiveTools(toolNames: string[]): void {
    const nextActive = [...toolNames];
    validateUniqueNames(nextActive, "Duplicate active tool name(s)");
    validateKnownNames(nextActive, this.tools);
    this.commit(nextActive, this.tools);
  }

  /** 使用时按名解析；每次返回新数组，天然隔离后续白名单变更。 */
  getActiveTools(): AgentTool[] {
    return this.active.map((name) => {
      const tool = this.tools.get(name);
      if (!tool) {
        // 内部一致性保护：setter 已保证 active 必然可解析
        throw new HarnessError("invalid_state", `active tool no longer registered: ${name}`);
      }
      return tool;
    });
  }

  private commit(nextActive: string[], nextTools: Map<string, AgentTool>): void {
    const previous = [...this.active];
    this.tools = nextTools;
    this.active = nextActive;
    this.changeLog.push({
      type: "active_tools_change",
      activeToolNames: [...nextActive],
      previousToolNames: previous,
      at: this.clock(),
    });
  }
}

function validateUniqueNames(names: string[], message: string): void {
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const name of names) {
    if (seen.has(name)) {
      duplicates.add(name);
    }
    seen.add(name);
  }
  if (duplicates.size > 0) {
    throw new HarnessError("invalid_argument", `${message}: ${[...duplicates].join(", ")}`);
  }
}

function validateKnownNames(names: string[], tools: Map<string, AgentTool>): void {
  const known = [...tools.keys()];
  const unknown = names.filter((name) => !tools.has(name));
  if (unknown.length > 0) {
    throw new HarnessError(
      "invalid_argument",
      `Unknown tool name(s): ${unknown.join(", ")}; known: ${known.join(", ")}`,
    );
  }
}
