/**
 * D83：CBOR 教学子集的共享常量、限制与错误类型。
 *
 * PI 源码对照：packages/protocol/src/cbor/options.ts。
 * 所有限制面向「不可信载荷」：默认值足够日常协议消息使用，
 * 超限一律拒绝而不是静默截断。
 */

export const UINT32_BASE = 0x1_0000_0000;
export const MAX_UINT32 = 0xffff_ffff;
const MAX_CONFIGURED_DEPTH = 512;

/** 默认最大编码字节数与字符串/字节串长度。 */
export const DEFAULT_MAX_CBOR_BYTE_LENGTH = 16 * 1024 * 1024;
/** 默认数组/ map 最大元素数。 */
export const DEFAULT_MAX_CBOR_CONTAINER_LENGTH = 1_000_000;
/** 默认最大递归深度。 */
export const DEFAULT_MAX_CBOR_DEPTH = 64;

export interface CborOptions {
  maxByteLength?: number;
  maxContainerLength?: number;
  maxDepth?: number;
}

export interface ResolvedCborOptions {
  maxByteLength: number;
  maxContainerLength: number;
  maxDepth: number;
}

export class CborError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CborError";
  }
}

export const textEncoder = new TextEncoder();
export const textDecoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

function resolveLimit(name: string, value: number, maximum: number): number {
  if (!Number.isSafeInteger(value) || value < 0 || value > maximum) {
    throw new RangeError(`${name} must be an integer between 0 and ${maximum}`);
  }
  return value;
}

export function resolveOptions(options?: CborOptions): ResolvedCborOptions {
  return {
    maxByteLength: resolveLimit(
      "maxByteLength",
      options?.maxByteLength ?? DEFAULT_MAX_CBOR_BYTE_LENGTH,
      MAX_UINT32,
    ),
    maxContainerLength: resolveLimit(
      "maxContainerLength",
      options?.maxContainerLength ?? DEFAULT_MAX_CBOR_CONTAINER_LENGTH,
      MAX_UINT32,
    ),
    maxDepth: resolveLimit(
      "maxDepth",
      options?.maxDepth ?? DEFAULT_MAX_CBOR_DEPTH,
      MAX_CONFIGURED_DEPTH,
    ),
  };
}
