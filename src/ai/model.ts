/**
 * D6：Model 元数据与模型引用解析。
 *
 * PI 源码对照：packages/ai/src/types.ts 第 773 行的 Model<TApi>、
 * packages/ai/src/models.ts 的 Models 注册门面。
 * 教学版省略泛型 api 约束、thinkingLevelMap、compat、samplingParams、
 * headers 等 Provider 专属字段，在 D7 接入真实 Provider 时按需补回。
 */

/** 教学版支持的 API 形态；D7 增加 openai-completions 的真实调用。 */
export type ModelApi = "faux" | "openai-completions";

export type ModelInput = "text" | "image";

export interface ModelCost {
  /** 单价：美元 / 百万 token。 */
  input: number;
  output: number;
  cacheRead?: number;
  cacheWrite?: number;
}

export interface Model {
  /** 模型在 Provider 内的 id，如 faux-1 / gpt-4o-mini。 */
  id: string;
  /** 展示名。 */
  name: string;
  api: ModelApi;
  /** Provider 标识；与 id 组成全局唯一键 provider/id。 */
  provider: string;
  baseUrl: string;
  /** 是否支持 thinking/reasoning。 */
  reasoning: boolean;
  input: ModelInput[];
  cost: ModelCost;
  /** 上下文窗口 token 数，压缩决策使用。 */
  contextWindow: number;
  /** 单次回复最大输出 token 数。 */
  maxTokens: number;
}

export interface ModelRef {
  provider: string;
  modelId: string;
}

/** 模型引用的规范字符串形式：provider/model-id。 */
export function formatModelRef(ref: ModelRef): string {
  return `${ref.provider}/${ref.modelId}`;
}

/**
 * 解析 provider/model-id 字符串。
 * 非法格式抛 Error，由调用方决定是回退默认模型还是终止启动。
 */
export function parseModelRef(value: string): ModelRef {
  const slash = value.indexOf("/");
  if (slash <= 0 || slash === value.length - 1 || value.indexOf("/", slash + 1) !== -1) {
    throw new Error(`Invalid model ref "${value}", expected "provider/model-id"`);
  }
  return {
    provider: value.slice(0, slash),
    modelId: value.slice(slash + 1),
  };
}

export function modelKey(provider: string, id: string): string {
  return `${provider}/${id}`;
}
