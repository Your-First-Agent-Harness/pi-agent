/**
 * D72：prompt templates 与 system prompt 组装。
 *
 * PI 源码对照：packages/agent/src/harness/prompt-templates.ts、system-prompt.ts。
 * 系统提示不是静态字符串，而是每轮快照时按「模板 → 变量替换 → 技能段 → 工具段」
 * 现场拼装的动态产物；外部还可通过 SystemPromptProvider 完全接管组装结果。
 *
 * 失败语义（任务卡验收）：模板缺变量或 provider 抛错都必须在 turn 工作开始前失败，
 * prepareTurn 借 PhaseMachine.run 的 finally 保证相位回到 idle，状态机不卡死。
 */

import type { AgentTool } from "../agent/types.ts";
import { PhaseMachine } from "../harness/phase.ts";
import { formatSkillInvocation, type Skill } from "./skills.ts";

export type TemplateVariables = Record<string, string>;

export class TemplateError extends Error {
  readonly code: "missing_variable";
  readonly missing: string[];

  constructor(missing: string[]) {
    super(`prompt template references unknown variable(s): ${missing.join(", ")}`);
    this.name = "TemplateError";
    this.code = "missing_variable";
    this.missing = missing;
  }
}

const TEMPLATE_VAR_PATTERN = /\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g;

/** 列出模板引用的全部变量名（按首次出现顺序，去重）。 */
export function extractTemplateVariables(template: string): string[] {
  const names: string[] = [];
  for (const match of template.matchAll(TEMPLATE_VAR_PATTERN)) {
    const name = match[1]!;
    if (!names.includes(name)) {
      names.push(name);
    }
  }
  return names;
}

/**
 * ① 模板变量替换：{{name}} 语法；缺失变量一次性报全（TemplateError 带 missing 清单），
 * 不允许悄悄替换成空字符串——提示里出现空段比直接报错更难排查。
 */
export function renderTemplate(template: string, variables: TemplateVariables): string {
  const missing = extractTemplateVariables(template).filter((name) => !(name in variables));
  if (missing.length > 0) {
    throw new TemplateError(missing);
  }
  return template.replace(TEMPLATE_VAR_PATTERN, (_match, name: string) => variables[name]!);
}

/** ③ 工具片段按需注入：没有激活工具时返回空串，不输出空标题。 */
export function renderToolSection(tools: AgentTool[]): string {
  if (tools.length === 0) {
    return "";
  }
  const lines = ["## Available tools", ...tools.map((tool) => `- ${tool.name}: ${tool.description}`)];
  return lines.join("\n");
}

/** 技能段：disableModelInvocation 的技能只供 UI/手动触发，不进模型上下文。 */
export function renderSkillSection(skills: Skill[]): string {
  const active = skills.filter((skill) => !skill.disableModelInvocation);
  if (active.length === 0) {
    return "";
  }
  return ["## Skills", active.map((skill) => formatSkillInvocation(skill)).join("\n\n")].join("\n");
}

export interface SystemPromptInput {
  /** 默认组装流程产出的完整提示，provider 可包装或整体替换。 */
  defaultPrompt: string;
  /** 已经过变量替换的模板正文（不含技能/工具段）。 */
  renderedBase: string;
  tools: AgentTool[];
  skills: Skill[];
  variables: TemplateVariables;
}

/** ② system prompt provider 回调：应用层接管组装的扩展点。 */
export type SystemPromptProvider = (input: SystemPromptInput) => Promise<string> | string;

export interface SystemPromptAssembly {
  basePrompt: string;
  variables?: TemplateVariables;
  tools: AgentTool[];
  skills: Skill[];
  provider?: SystemPromptProvider;
}

/** 按固定顺序拼装：模板正文 → 技能段 → 工具段；有 provider 时交给 provider 定稿。 */
export async function assembleSystemPrompt(assembly: SystemPromptAssembly): Promise<string> {
  const variables = assembly.variables ?? {};
  const renderedBase = renderTemplate(assembly.basePrompt, variables);
  const sections = [renderedBase];
  const skillSection = renderSkillSection(assembly.skills);
  if (skillSection) {
    sections.push(skillSection);
  }
  const toolSection = renderToolSection(assembly.tools);
  if (toolSection) {
    sections.push(toolSection);
  }
  const defaultPrompt = sections.join("\n\n");

  if (!assembly.provider) {
    return defaultPrompt;
  }
  return assembly.provider({
    defaultPrompt,
    renderedBase,
    tools: assembly.tools,
    skills: assembly.skills,
    variables,
  });
}

/**
 * 在 turn 相位内完成组装：任何抛错（缺变量、provider 失败）都在返回前冒泡，
 * PhaseMachine.run 的 finally 保证相位复位 idle——调用方不会拿到「半启动」的轮次。
 */
export async function prepareTurn(
  phase: PhaseMachine,
  assembly: SystemPromptAssembly,
): Promise<string> {
  return phase.run("turn", () => assembleSystemPrompt(assembly));
}
