/**
 * D3：配置加载。
 *
 * PI 源码对照：
 * - packages/coding-agent/src/core/settings-manager.ts（user/project 两层 settings.json）
 * - packages/ai/src/env-api-keys.ts（环境变量密钥解析）
 *
 * 教学版只做两层：内置默认值 < PI_ 前缀环境变量覆盖。
 * 多源 settings 层级、项目信任与热重载在 D91 再实现。
 */

export type LogLevel = "debug" | "info" | "warn" | "error";

export interface AgentConfig {
  logLevel: LogLevel;
  provider: string;
  model: string;
  baseUrl: string;
  apiKey: string;
  /** 模型上下文窗口大小（token 估算值），压缩决策在 D69 使用。 */
  contextWindowTokens: number;
  /** 为下一次回复预留的 token 数，对照 PI settings 的 reserveTokens。 */
  reserveTokens: number;
}

export const DEFAULT_CONFIG: AgentConfig = {
  logLevel: "info",
  provider: "openai-compatible",
  model: "gpt-4o-mini",
  baseUrl: "https://api.openai.com/v1",
  apiKey: "",
  contextWindowTokens: 128_000,
  reserveTokens: 16_384,
};

const LOG_LEVELS: readonly LogLevel[] = ["debug", "info", "warn", "error"];

function isLogLevel(value: string): value is LogLevel {
  return (LOG_LEVELS as readonly string[]).includes(value);
}

function positiveInt(value: string | undefined, fallback: number): number {
  if (value === undefined) {
    return fallback;
  }
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

/**
 * 从环境变量加载配置；未知值静默回退默认值，保证错误环境不会让进程崩溃。
 * 参数可注入，便于测试不依赖真实 process.env。
 */
export function loadConfig(env: Record<string, string | undefined> = process.env): AgentConfig {
  const logLevel = env.PI_LOG_LEVEL;
  return {
    ...DEFAULT_CONFIG,
    model: env.PI_MODEL_NAME ?? DEFAULT_CONFIG.model,
    baseUrl: env.PI_MODEL_BASE_URL ?? DEFAULT_CONFIG.baseUrl,
    apiKey: env.PI_MODEL_API_KEY ?? "",
    logLevel: logLevel !== undefined && isLogLevel(logLevel) ? logLevel : DEFAULT_CONFIG.logLevel,
    contextWindowTokens: positiveInt(env.PI_CONTEXT_WINDOW_TOKENS, DEFAULT_CONFIG.contextWindowTokens),
    reserveTokens: positiveInt(env.PI_RESERVE_TOKENS, DEFAULT_CONFIG.reserveTokens),
  };
}

const REDACTED = "***redacted***";

/** 脱敏后的配置快照，可安全打印到日志或 CLI 输出。 */
export function redactConfig(config: AgentConfig): Record<string, unknown> {
  return {
    ...config,
    apiKey: config.apiKey ? REDACTED : "",
  };
}
