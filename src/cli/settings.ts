/** D90：settings 分层与 project trust。优先级：默认 < user < project < env < CLI。 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { AgentConfig, LogLevel } from "../core/config.ts";
import { DEFAULT_CONFIG } from "../core/config.ts";
import type { CliArgs } from "./args.ts";

export interface SettingsFile {
  provider?: string;
  model?: string;
  baseUrl?: string;
  logLevel?: LogLevel;
  contextWindowTokens?: number;
  reserveTokens?: number;
}

export interface ResolvedSettings extends AgentConfig {
  sources: readonly string[];
  projectTrusted: boolean;
  toolsAllowed: boolean;
}

export interface SettingsPaths {
  userFile: string;
  projectFile: string;
  trustFile: string;
}

export function settingsPaths(userDir: string, projectDir: string): SettingsPaths {
  return { userFile: join(userDir, "settings.json"), projectFile: join(projectDir, ".pi", "settings.json"), trustFile: join(userDir, "trusted-projects.json") };
}

async function readSettings(path: string): Promise<SettingsFile> {
  try { return JSON.parse(await readFile(path, "utf8")) as SettingsFile; }
  catch (error) { if (error instanceof Error && "code" in error && error.code === "ENOENT") return {}; throw new Error(`Invalid settings file ${path}`, { cause: error }); }
}

async function readTrust(path: string, projectDir: string): Promise<boolean> {
  try { const values = JSON.parse(await readFile(path, "utf8")) as unknown; return Array.isArray(values) && values.includes(projectDir); }
  catch (error) { if (error instanceof Error && "code" in error && error.code === "ENOENT") return false; throw new Error(`Invalid trust file ${path}`, { cause: error }); }
}

export async function resolveSettings(options: { userDir: string; projectDir: string; env?: Record<string, string | undefined>; cli?: CliArgs }): Promise<ResolvedSettings> {
  const paths = settingsPaths(options.userDir, options.projectDir);
  const user = await readSettings(paths.userFile);
  const project = await readSettings(paths.projectFile);
  const env = options.env ?? process.env;
  const cli = options.cli;
  const projectTrusted = cli?.approve === true || await readTrust(paths.trustFile, options.projectDir);
  const merged = { ...DEFAULT_CONFIG, ...user, ...project };
  const settings: AgentConfig = {
    ...merged,
    provider: cli?.provider ?? env.PI_PROVIDER ?? merged.provider,
    model: cli?.model ?? env.PI_MODEL_NAME ?? merged.model,
    apiKey: cli?.apiKey ?? env.PI_MODEL_API_KEY ?? merged.apiKey,
    baseUrl: env.PI_MODEL_BASE_URL ?? merged.baseUrl,
  };
  return { ...settings, sources: ["defaults", paths.userFile, paths.projectFile, "environment", "cli"], projectTrusted, toolsAllowed: projectTrusted && !(cli?.noTools ?? false) };
}

export async function trustProject(userDir: string, projectDir: string): Promise<void> {
  const path = settingsPaths(userDir, projectDir).trustFile;
  let values: unknown = [];
  try { values = JSON.parse(await readFile(path, "utf8")); } catch (error) { if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error; }
  const projects = Array.isArray(values) ? values.filter((value): value is string => typeof value === "string") : [];
  if (!projects.includes(projectDir)) projects.push(projectDir);
  await mkdir(userDir, { recursive: true });
  await writeFile(path, `${JSON.stringify(projects, null, 2)}\n`, "utf8");
}

export function assertToolsAllowed(settings: Pick<ResolvedSettings, "toolsAllowed" | "projectTrusted">): void {
  if (!settings.projectTrusted) throw new Error("Project is not trusted; pass --approve or trust it before enabling tools");
  if (!settings.toolsAllowed) throw new Error("Tool execution is disabled for this invocation");
}
