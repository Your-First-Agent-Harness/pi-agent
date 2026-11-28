/**
 * D7：模型层错误归一化。
 *
 * PI 源码对照：packages/ai/src/utils/error-body.ts（formatProviderError/normalizeProviderError）。
 * 教学版只保留两类信息：HTTP 状态码与响应体摘要；PI 的重试分类在 D20 取消/超时主题再补。
 */

export interface ProviderErrorOptions {
  cause?: unknown;
  httpStatus?: number;
  bodyExcerpt?: string;
}

export class ProviderError extends Error {
  readonly httpStatus?: number;
  readonly bodyExcerpt?: string;

  constructor(message: string, options: ProviderErrorOptions = {}) {
    super(
      message,
      options.cause !== undefined ? { cause: options.cause } : undefined,
    );
    this.name = "ProviderError";
    if (options.httpStatus !== undefined) {
      this.httpStatus = options.httpStatus;
    }
    if (options.bodyExcerpt !== undefined) {
      this.bodyExcerpt = options.bodyExcerpt;
    }
  }
}

/** 截断错误响应体，避免把整段 HTML 错误页灌进上下文。 */
export function excerptBody(body: string, maxLength = 500): string {
  const trimmed = body.trim();
  return trimmed.length > maxLength ? `${trimmed.slice(0, maxLength)}…(truncated)` : trimmed;
}
