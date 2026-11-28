/**
 * D11：从 AgentConfig 构造 OpenAI 兼容 Model。
 *
 * 真实 Provider 的模型目录通常由远端 catalog 下发（PI 的 models.generated.ts）；
 * 教学版配置只给一个模型名，元数据用保守默认值，D64 接成本表时再细化。
 */

import type { AgentConfig } from "../core/config.ts";
import type { Model } from "./model.ts";

export function createConfigModel(config: AgentConfig): Model {
  return {
    id: config.model,
    name: config.model,
    api: "openai-completions",
    provider: config.provider,
    baseUrl: config.baseUrl,
    reasoning: false,
    input: ["text"],
    cost: { input: 0, output: 0 },
    contextWindow: config.contextWindowTokens,
    maxTokens: 4_096,
  };
}

export interface DemoConfig {
  apiKey: string;
  model: string;
  baseUrl: string;
}

/** 解析 Demo 所需配置；缺 key 时返回 null，调用方走安全跳过路径。 */
export function resolveDemoConfig(
  env: Record<string, string | undefined>,
): DemoConfig | null {
  const apiKey = env.PI_MODEL_API_KEY ?? "";
  if (!apiKey) {
    return null;
  }
  return {
    apiKey,
    model: env.PI_MODEL_NAME ?? "gpt-4o-mini",
    baseUrl: env.PI_MODEL_BASE_URL ?? "https://api.openai.com/v1",
  };
}
