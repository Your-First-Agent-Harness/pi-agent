/**
 * D64：token usage 累计与成本计算。
 *
 * PI 源码对照：packages/ai/src/types.ts 的 Usage（377 行）、
 * coding-agent/src/core/usage-totals.ts。
 * 纯函数 + 累计器，不接触任何 Provider；单价表是教学示例值，不是真实报价。
 */

export interface Usage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  /** output 的子集：推理/思考 token；未上报时为 undefined。 */
  reasoning?: number;
  totalTokens: number;
}

export interface ModelPrice {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  currency: string;
}

export interface CostBreakdown {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  total: number;
  currency: string;
}

/**
 * 教学单价表（美元/百万 token，示例值）。
 * faux 模型全 0，保证离线测试永远不产生成本。
 */
export const MODEL_PRICES: Record<string, ModelPrice> = {
  "faux/faux-1": { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, currency: "USD" },
  "example/example-turbo": {
    input: 2,
    output: 8,
    cacheRead: 0.2,
    cacheWrite: 2.5,
    currency: "USD",
  },
};

const PER_MILLION = 1_000_000;

export function emptyUsage(): Usage {
  return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0 };
}

/** 单次 usage 的成本；单价单位是美元/百万 token。 */
export function calculateCost(usage: Usage, price: ModelPrice): CostBreakdown {
  const input = (usage.input * price.input) / PER_MILLION;
  const output = (usage.output * price.output) / PER_MILLION;
  const cacheRead = (usage.cacheRead * price.cacheRead) / PER_MILLION;
  const cacheWrite = (usage.cacheWrite * price.cacheWrite) / PER_MILLION;
  return {
    input,
    output,
    cacheRead,
    cacheWrite,
    total: input + output + cacheRead + cacheWrite,
    currency: price.currency,
  };
}

export interface UsageTotals {
  usage: Usage;
  /** 本次累计涉及的所有模型引用。 */
  models: string[];
  /** 单价表中找不到的模型，成本按 0 计并在此告警。 */
  unknownModels: string[];
  cost: CostBreakdown;
}

/**
 * 多轮 usage 累计器：按模型引用分别记账，
 * 未知单价降级为 0 成本但 token 数照常累计，并记录到 unknownModels。
 */
export class UsageAccumulator {
  private summed = emptyUsage();
  private readonly perModel = new Map<string, Usage>();
  private readonly unknownModels = new Set<string>();

  add(modelRef: string, usage: Usage): void {
    this.summed = addUsage(this.summed, usage);
    const current = this.perModel.get(modelRef) ?? emptyUsage();
    this.perModel.set(modelRef, addUsage(current, usage));
    if (!MODEL_PRICES[modelRef]) {
      this.unknownModels.add(modelRef);
    }
  }

  get totals(): Usage {
    return { ...this.summed };
  }

  get modelCount(): number {
    return this.perModel.size;
  }

  /** 汇总成本：已知模型按单价表，未知模型成本为 0 并告警。 */
  settle(): UsageTotals {
    const zero: CostBreakdown = {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      total: 0,
      currency: "USD",
    };
    let cost = zero;
    for (const [modelRef, usage] of this.perModel) {
      const price = MODEL_PRICES[modelRef];
      if (!price) {
        continue;
      }
      const partial = calculateCost(usage, price);
      cost = {
        input: cost.input + partial.input,
        output: cost.output + partial.output,
        cacheRead: cost.cacheRead + partial.cacheRead,
        cacheWrite: cost.cacheWrite + partial.cacheWrite,
        total: cost.total + partial.total,
        currency: partial.currency,
      };
    }
    return {
      usage: this.totals,
      models: [...this.perModel.keys()],
      unknownModels: [...this.unknownModels],
      cost,
    };
  }
}

function addUsage(a: Usage, b: Usage): Usage {
  return {
    input: a.input + b.input,
    output: a.output + b.output,
    cacheRead: a.cacheRead + b.cacheRead,
    cacheWrite: a.cacheWrite + b.cacheWrite,
    reasoning: optionalSum(a.reasoning, b.reasoning),
    totalTokens: a.totalTokens + b.totalTokens,
  };
}

function optionalSum(a: number | undefined, b: number | undefined): number | undefined {
  if (a === undefined && b === undefined) {
    return undefined;
  }
  return (a ?? 0) + (b ?? 0);
}
