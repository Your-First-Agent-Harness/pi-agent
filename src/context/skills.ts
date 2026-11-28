/**
 * D71：skills 资源加载。
 *
 * PI 源码对照：packages/agent/src/harness/skills.ts。
 * 核心观点（任务卡）：技能是带元数据的提示资源，不是新机制——加载结果就是
 * 一组带 name/description 的 Markdown 文本，进入 system prompt 的方式与普通提示无异。
 *
 * 教学版取舍（零运行时依赖）：
 * - PI 用 yaml 包解析 frontmatter、ignore 包处理忽略规则；本模块手写只支持
 *   `key: value` 单行语法的极简解析器，复杂 YAML 直接报 parse_failed
 * - 目录约定：<source>/<skill-name>/SKILL.md，或 <source>/<skill-name>.md
 * - 文件访问全部走 SkillFileSystem 接缝，node:fs 适配器在独立文件
 */

import { err, ok, type FsError, type Result } from "../tools/result.ts";

export interface Skill {
  name: string;
  description: string;
  /** frontmatter 之后的 Markdown 正文。 */
  content: string;
  filePath: string;
  disableModelInvocation: boolean;
  /** provenance：来源目录标识，去重冲突时可追溯技能从哪里加载。 */
  source: string;
}

export type SkillDiagnosticCode =
  | "read_failed"
  | "parse_failed"
  | "invalid_metadata"
  | "duplicate_skill";

export interface SkillDiagnostic {
  type: "warning";
  code: SkillDiagnosticCode;
  message: string;
  path: string;
}

export interface SkillSource {
  /** 技能根目录（传给 SkillFileSystem 的路径）。 */
  path: string;
  /** provenance 标签，例如 "project" / "user"；原样保留不解释。 */
  label: string;
}

/** 加载器只认识这个最小文件系统接缝，测试用内存假实现，生产用 node 适配器。 */
export interface SkillFileSystem {
  listDirectory(path: string): Promise<Result<string[], FsError>>;
  readTextFile(path: string): Promise<Result<string, FsError>>;
  isDirectory(path: string): Promise<boolean>;
  pathExists(path: string): Promise<boolean>;
}

export interface LoadedSkills {
  skills: Skill[];
  diagnostics: SkillDiagnostic[];
}

const MAX_NAME_LENGTH = 64;
const MAX_DESCRIPTION_LENGTH = 1024;
const SKILL_FILE = "SKILL.md";

// ---------------------------------------------------------------------------
// frontmatter：极简 YAML 子集（单行 key: value）
// ---------------------------------------------------------------------------

export interface ParsedSkillFile {
  frontmatter: Record<string, string | boolean>;
  body: string;
}

/** 解析 `---` 包裹的 frontmatter；没有 frontmatter 时返回空元数据（不报错）。 */
export function parseSkillFrontmatter(content: string): Result<ParsedSkillFile, Error> {
  const normalized = content.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  if (!normalized.startsWith("---\n")) {
    return ok({ frontmatter: {}, body: normalized.trim() });
  }
  const endIndex = normalized.indexOf("\n---", 4);
  if (endIndex === -1) {
    return err(new Error("frontmatter is missing its closing --- fence"));
  }
  const yamlBlock = normalized.slice(4, endIndex);
  const body = normalized.slice(endIndex + 4).trim();
  const frontmatter: Record<string, string | boolean> = {};
  for (const line of yamlBlock.split("\n")) {
    if (line.trim() === "") {
      continue;
    }
    const match = /^([a-z0-9][a-z0-9-]*):(?:\s*(.*))?$/.exec(line);
    if (!match) {
      return err(new Error(`unsupported frontmatter syntax: ${line}`));
    }
    const key = match[1]!;
    const raw = (match[2] ?? "").trim();
    frontmatter[key] = parseScalar(raw);
  }
  return ok({ frontmatter, body });
}

function parseScalar(raw: string): string | boolean {
  if (raw === "true") {
    return true;
  }
  if (raw === "false") {
    return false;
  }
  const quoted = /^"(.*)"$/.exec(raw) ?? /^'(.*)'$/.exec(raw);
  return quoted ? quoted[1]! : raw;
}

// ---------------------------------------------------------------------------
// 元数据校验
// ---------------------------------------------------------------------------

function validateName(name: string): string | undefined {
  if (name.length === 0 || name.length > MAX_NAME_LENGTH) {
    return `skill name must be 1-${MAX_NAME_LENGTH} characters`;
  }
  if (!/^[a-z0-9-]+$/.test(name)) {
    return "skill name may only contain lowercase a-z, 0-9 and hyphens";
  }
  if (name.startsWith("-") || name.endsWith("-") || name.includes("--")) {
    return "skill name must not start/end with a hyphen or contain consecutive hyphens";
  }
  return undefined;
}

function validateDescription(description: unknown): string | undefined {
  if (typeof description !== "string" || description.trim() === "") {
    return "description is required in frontmatter";
  }
  if (description.length > MAX_DESCRIPTION_LENGTH) {
    return `description exceeds ${MAX_DESCRIPTION_LENGTH} characters (${description.length})`;
  }
  return undefined;
}

function joinPath(base: string, child: string): string {
  return `${base.replace(/\/+$/, "")}/${child}`;
}

function parentName(path: string): string {
  const normalized = path.replace(/\/+$/, "");
  const slash = normalized.lastIndexOf("/");
  return slash === -1 ? normalized : normalized.slice(slash + 1);
}

// ---------------------------------------------------------------------------
// 目录扫描与加载
// ---------------------------------------------------------------------------

async function loadSkillFile(
  fs: SkillFileSystem,
  filePath: string,
  fallbackName: string,
  source: string,
): Promise<{ skill: Skill | null; diagnostics: SkillDiagnostic[] }> {
  const diagnostics: SkillDiagnostic[] = [];
  const read = await fs.readTextFile(filePath);
  if (!read.ok) {
    diagnostics.push({ type: "warning", code: "read_failed", message: read.error.message, path: filePath });
    return { skill: null, diagnostics };
  }

  const parsed = parseSkillFrontmatter(read.value);
  if (!parsed.ok) {
    diagnostics.push({ type: "warning", code: "parse_failed", message: parsed.error.message, path: filePath });
    return { skill: null, diagnostics };
  }

  const { frontmatter, body } = parsed.value;
  const name = typeof frontmatter.name === "string" ? frontmatter.name : fallbackName;
  const nameError = validateName(name);
  if (nameError) {
    diagnostics.push({ type: "warning", code: "invalid_metadata", message: nameError, path: filePath });
  }
  const descriptionError = validateDescription(frontmatter.description);
  if (descriptionError) {
    diagnostics.push({ type: "warning", code: "invalid_metadata", message: descriptionError, path: filePath });
    return { skill: null, diagnostics };
  }
  if (nameError) {
    return { skill: null, diagnostics };
  }

  return {
    skill: {
      name,
      description: frontmatter.description as string,
      content: body,
      filePath,
      disableModelInvocation: frontmatter["disable-model-invocation"] === true,
      source,
    },
    diagnostics,
  };
}

/** 扫描单个来源目录：子目录里的 SKILL.md 与根级 <name>.md 都算技能。 */
async function loadFromSource(
  fs: SkillFileSystem,
  source: SkillSource,
): Promise<LoadedSkills> {
  const skills: Skill[] = [];
  const diagnostics: SkillDiagnostic[] = [];
  if (!(await fs.pathExists(source.path))) {
    // 来源目录缺失是合法状态（用户级目录可能尚未创建），静默跳过
    return { skills, diagnostics };
  }
  const listed = await fs.listDirectory(source.path);
  if (!listed.ok) {
    diagnostics.push({ type: "warning", code: "read_failed", message: listed.error.message, path: source.path });
    return { skills, diagnostics };
  }

  for (const entry of listed.value.sort((a, b) => a.localeCompare(b))) {
    if (entry.startsWith(".")) {
      continue;
    }
    const fullPath = joinPath(source.path, entry);
    if (await fs.isDirectory(fullPath)) {
      const skillFile = joinPath(fullPath, SKILL_FILE);
      if (await fs.pathExists(skillFile)) {
        const loaded = await loadSkillFile(fs, skillFile, entry, source.label);
        if (loaded.skill) {
          skills.push(loaded.skill);
        }
        diagnostics.push(...loaded.diagnostics);
      }
    } else if (entry.endsWith(".md")) {
      const fallbackName = entry.slice(0, -".md".length);
      const loaded = await loadSkillFile(fs, fullPath, fallbackName, source.label);
      if (loaded.skill) {
        skills.push(loaded.skill);
      }
      diagnostics.push(...loaded.diagnostics);
    }
  }
  return { skills, diagnostics };
}

/**
 * 多来源加载 + 去重 + provenance。
 * 来源按参数顺序构成优先级：同名技能先到先得，后者产生 duplicate_skill 诊断而不是覆盖。
 */
export async function loadSkills(
  fs: SkillFileSystem,
  sources: SkillSource[],
): Promise<LoadedSkills> {
  const skills: Skill[] = [];
  const diagnostics: SkillDiagnostic[] = [];
  const known = new Set<string>();

  for (const source of sources) {
    const loaded = await loadFromSource(fs, source);
    diagnostics.push(...loaded.diagnostics);
    for (const skill of loaded.skills) {
      if (known.has(skill.name)) {
        diagnostics.push({
          type: "warning",
          code: "duplicate_skill",
          message: `skill "${skill.name}" from ${source.label} is shadowed by an earlier source`,
          path: skill.filePath,
        });
        continue;
      }
      known.add(skill.name);
      skills.push(skill);
    }
  }
  return { skills, diagnostics };
}

/** 技能注入模型时的包裹格式，与 PI 的 <skill> 块保持一致；location 取技能所在目录名。 */
export function formatSkillInvocation(skill: Skill, additionalInstructions?: string): string {
  const normalized = skill.filePath.replace(/\/+$/, "");
  const lastSlash = normalized.lastIndexOf("/");
  const dir = lastSlash <= 0 ? "/" : normalized.slice(0, lastSlash);
  const location = parentName(dir);
  const block =
    `<skill name="${skill.name}" location="${location}">\n` +
    `References are relative to ${location}.\n\n${skill.content}\n</skill>`;
  return additionalInstructions ? `${block}\n\n${additionalInstructions}` : block;
}

/**
 * ③ 快照浅拷贝：TurnSnapshot 持有技能列表副本，之后重新加载不影响已经开始的轮次；
 * content 是字符串原始值，浅拷贝足以隔离数组与对象层面的变更。
 */
export function snapshotSkills(skills: Skill[]): Skill[] {
  return skills.map((skill) => ({ ...skill }));
}

/**
 * 技能注册表：进程内持有当前技能集，reload 热加载后下一轮取 snapshot 即见新集；
 * 旧快照不受影响，天然满足「在途轮次用旧配置、下一轮用新配置」的快照语义。
 */
export class SkillRegistry {
  private skills: Skill[] = [];
  private diagnostics: SkillDiagnostic[] = [];

  constructor(
    private readonly fs: SkillFileSystem,
    private readonly sources: SkillSource[],
  ) {}

  async reload(): Promise<LoadedSkills> {
    const loaded = await loadSkills(this.fs, this.sources);
    this.skills = loaded.skills;
    this.diagnostics = loaded.diagnostics;
    return { skills: this.snapshot(), diagnostics: [...this.diagnostics] };
  }

  /** 当前技能集的浅拷贝快照。 */
  snapshot(): Skill[] {
    return snapshotSkills(this.skills);
  }

  getDiagnostics(): SkillDiagnostic[] {
    return [...this.diagnostics];
  }
}
