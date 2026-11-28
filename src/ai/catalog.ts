/**
 * D6：内置模型目录。
 *
 * PI 源码对照：packages/ai/src/providers/faux.ts 的默认常量
 * （faux-1 / Faux Model / http://localhost:0）与 models.generated.ts 的目录机制。
 * PI 的真实目录由脚本从各 Provider 生成；教学版手写一份最小目录，
 * 真实 Provider 模型在 D7 接入时追加。
 */

import { type Model, modelKey } from "./model.ts";
import { ModelRegistry } from "./registry.ts";

export const FAUX_PROVIDER = "faux";
export const FAUX_MODEL_ID = "faux-1";
export const FAUX_MODEL_REF = modelKey(FAUX_PROVIDER, FAUX_MODEL_ID);

export function createFauxModel(): Model {
  return {
    id: FAUX_MODEL_ID,
    name: "Faux Model",
    api: "faux",
    provider: FAUX_PROVIDER,
    // 离线模型永不触网，保留一个不可路由地址作为显式标记
    baseUrl: "http://localhost:0",
    reasoning: false,
    input: ["text"],
    cost: { input: 0, output: 0 },
    contextWindow: 128_000,
    maxTokens: 4_096,
  };
}

/** 内置目录：当前只有离线 faux，D7 起追加 OpenAI 兼容模型。 */
export function createBuiltinCatalog(): Model[] {
  return [createFauxModel()];
}

/** 注册完全部内置模型的注册表。 */
export function createRegistryWithBuiltins(): ModelRegistry {
  const registry = new ModelRegistry();
  for (const model of createBuiltinCatalog()) {
    registry.register(model);
  }
  return registry;
}
