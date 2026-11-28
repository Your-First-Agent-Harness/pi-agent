/**
 * D63：会话格式迁移注册表。
 *
 * PI 源码对照：coding-agent/docs/session-format.md 的版本史、
 * coding-agent/src/migrations.ts。
 *
 * 版本故事（与 PI 对齐）：
 * - v1：线性条目序列，无 id/parentId，靠文件顺序隐式串联
 * - v2：树结构，补 id/parentId，leaf 条目持久化分支游标
 * - v3：hookMessage 角色统一改名为 custom（扩展系统收口）
 *
 * 规则：
 * - 迁移步骤显式注册，缺步骤直接阻断，不允许跳级猜测
 * - 只升不降：目标版本低于当前版本报 SessionError
 * - 迁移是纯函数（文本进文本出），落盘重写由调用方决定，便于先备份
 */

import { SESSION_FORMAT_VERSION, SessionError } from "./types.ts";

export interface MigrationStep {
  from: number;
  to: number;
  name: string;
  apply(lines: Record<string, unknown>[]): Record<string, unknown>[];
}

export class MigrationRegistry {
  private readonly steps = new Map<number, MigrationStep>();

  register(step: MigrationStep): void {
    if (step.to !== step.from + 1) {
      throw new Error(`migration must upgrade by exactly one version: ${step.name}`);
    }
    this.steps.set(step.from, step);
  }

  get(fromVersion: number): MigrationStep | undefined {
    return this.steps.get(fromVersion);
  }
}

/** v1 线性 → v2 树：补 id 与 parentId 链。 */
const v1ToV2: MigrationStep = {
  from: 1,
  to: 2,
  name: "linear-to-tree",
  apply(lines) {
    let previousId: string | null = null;
    return lines.map((line, index) => {
      const id = `mig-${(index + 1).toString().padStart(4, "0")}`;
      const upgraded: Record<string, unknown> = {
        ...line,
        id,
        parentId: previousId,
      };
      previousId = id;
      return upgraded;
    });
  },
};

/** v2 树 → v3：hookMessage 角色改名 custom。 */
const v2ToV3: MigrationStep = {
  from: 2,
  to: 3,
  name: "rename-hook-message",
  apply(lines) {
    return lines.map((line) => {
      const message = line.message as { role?: string } | undefined;
      if (message?.role !== "hookMessage") {
        return line;
      }
      return {
        ...line,
        message: { ...message, role: "custom" },
      };
    });
  },
};

export const builtinMigrations: MigrationRegistry = new MigrationRegistry();
builtinMigrations.register(v1ToV2);
builtinMigrations.register(v2ToV3);

export interface MigrationResult {
  text: string;
  fromVersion: number;
  applied: string[];
}

export function migrateSessionFile(
  raw: string,
  registry: MigrationRegistry = builtinMigrations,
  targetVersion: number = SESSION_FORMAT_VERSION,
): MigrationResult {
  const lines = raw.split("\n").filter((line) => line.trim() !== "");
  if (lines.length === 0) {
    throw new SessionError("invalid_session", "cannot migrate an empty session file");
  }

  const header = JSON.parse(lines[0]!) as Record<string, unknown>;
  if (header.type !== "session" || typeof header.version !== "number") {
    throw new SessionError("invalid_session", "migration input is missing a versioned header");
  }
  const fromVersion = header.version;
  if (fromVersion > targetVersion) {
    throw new SessionError(
      "invalid_session",
      `downgrade is not supported: ${fromVersion} -> ${targetVersion}`,
    );
  }

  let entries = lines.slice(1).map((line) => JSON.parse(line) as Record<string, unknown>);
  const applied: string[] = [];
  let version = fromVersion;

  while (version < targetVersion) {
    const step = registry.get(version);
    if (!step) {
      throw new SessionError(
        "invalid_session",
        `no registered migration step from version ${version} to ${version + 1}`,
      );
    }
    entries = step.apply(entries);
    applied.push(step.name);
    version = step.to;
  }

  const migratedHeader = { ...header, version: targetVersion };
  const text = [
    JSON.stringify(migratedHeader),
    ...entries.map((entry) => JSON.stringify(entry)),
  ].join("\n").concat("\n");

  return { text, fromVersion, applied };
}
