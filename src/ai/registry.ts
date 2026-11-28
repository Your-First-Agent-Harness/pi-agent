/**
 * D6：模型注册表。
 *
 * PI 源码对照：packages/ai/src/models.ts（Models 类）、
 * packages/ai/src/models-store.ts（目录持久化）。
 * 教学版只做内存注册表；目录刷新与持久化是 PI 的生产能力，本项目不实现。
 */

import { type Model, formatModelRef, modelKey, parseModelRef } from "./model.ts";

export class ModelRegistryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ModelRegistryError";
  }
}

export class ModelRegistry {
  private readonly models = new Map<string, Model>();

  /** 注册模型；provider/id 重复时拒绝，避免静默覆盖。 */
  register(model: Model): void {
    const key = modelKey(model.provider, model.id);
    if (this.models.has(key)) {
      throw new ModelRegistryError(`Model already registered: ${key}`);
    }
    // 浅拷贝存储，注册后外部修改对象不会污染注册表
    this.models.set(key, { ...model, cost: { ...model.cost }, input: [...model.input] });
  }

  /** 按 provider + id 查询；未知模型返回 undefined（与 PI getModel 语义一致）。 */
  getModel(provider: string, id: string): Model | undefined {
    const stored = this.models.get(modelKey(provider, id));
    return stored ? { ...stored, cost: { ...stored.cost }, input: [...stored.input] } : undefined;
  }

  /** 按 "provider/model-id" 引用查询；坏引用抛错，未知模型返回 undefined。 */
  resolve(ref: string): Model | undefined {
    const parsed = parseModelRef(ref);
    return this.getModel(parsed.provider, parsed.modelId);
  }

  /** 列举模型；可按 provider 过滤，返回顺序按注册顺序确定。 */
  list(provider?: string): Model[] {
    const all = [...this.models.values()].map((model) => ({
      ...model,
      cost: { ...model.cost },
      input: [...model.input],
    }));
    return provider ? all.filter((model) => model.provider === provider) : all;
  }

  get size(): number {
    return this.models.size;
  }

  /** 启动期配置解析：把配置值解析成 Model，失败时回退默认并由调用方记日志。 */
  requireResolve(ref: string): Model {
    const model = this.resolve(ref);
    if (!model) {
      const known = this.list().map((entry) => formatModelRef({ provider: entry.provider, modelId: entry.id }));
      throw new ModelRegistryError(
        `Unknown model "${ref}". Registered models: ${known.join(", ") || "(none)"}`,
      );
    }
    return model;
  }
}
