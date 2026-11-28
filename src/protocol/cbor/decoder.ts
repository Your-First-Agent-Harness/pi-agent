/**
 * D84：CBOR 子集解码器（RFC 8949 严格定长子集）。
 *
 * PI 源码对照：packages/protocol/src/cbor/decoder.ts。
 * 与 D83 编码器互为逆运算，只接受同一套严格子集：
 * major 0–5 定长项 + major 7 的 false/true/null/float64；
 * 拒绝 tag（major 6）、break 与所有 indefinite-length 形式、
 * 重复 map 键、非字符串 map 键、非法 UTF-8、非有限数与超出限制的容器。
 * 解码器面对的是不可信网络载荷，任何歧义一律抛 CborError 而不是猜测。
 */

import {
  CborError,
  UINT32_BASE,
  resolveOptions,
  textDecoder,
  type CborOptions,
  type ResolvedCborOptions,
} from "./options.ts";

class CborReader {
  private offset = 0;

  constructor(
    private readonly bytes: Uint8Array,
    private readonly options: ResolvedCborOptions,
  ) {}

  /** 解码恰好一个 CBOR 项；多一个字节都视为协议错误。 */
  decode(): unknown {
    const value = this.readItem(0);
    if (this.offset !== this.bytes.byteLength) {
      throw new CborError("CBOR payload contains trailing data");
    }
    return value;
  }

  private readItem(depth: number): unknown {
    if (depth > this.options.maxDepth) {
      throw new CborError(`CBOR nesting depth exceeds configured limit of ${this.options.maxDepth}`);
    }
    const initial = this.readByte();
    const majorType = initial >>> 5;
    const additionalInfo = initial & 0x1f;

    switch (majorType) {
      case 0:
        return this.readArgument(additionalInfo);
      case 1: {
        const value = -1 - this.readArgument(additionalInfo);
        if (!Number.isSafeInteger(value)) {
          throw new CborError("Decoded CBOR integer is outside the safe range");
        }
        return value;
      }
      case 2: {
        const length = this.readLength(additionalInfo, "byte string", this.options.maxByteLength);
        // 零拷贝视图：输入字节由调用方持有，解码器不做多余复制。
        return new Uint8Array(this.readBytes(length));
      }
      case 3: {
        const length = this.readLength(additionalInfo, "text string", this.options.maxByteLength);
        const bytes = this.readBytes(length);
        try {
          return textDecoder.decode(bytes);
        } catch {
          throw new CborError("CBOR text string contains invalid UTF-8");
        }
      }
      case 4: {
        const length = this.readLength(additionalInfo, "array", this.options.maxContainerLength);
        const result: unknown[] = [];
        for (let index = 0; index < length; index += 1) {
          result.push(this.readItem(depth + 1));
        }
        return result;
      }
      case 5: {
        const length = this.readLength(additionalInfo, "map", this.options.maxContainerLength);
        const result: Record<string, unknown> = {};
        const seenKeys = new Set<string>();
        for (let index = 0; index < length; index += 1) {
          const key = this.readItem(depth + 1);
          if (typeof key !== "string") {
            throw new CborError("CBOR map keys must be strings");
          }
          if (seenKeys.has(key)) {
            throw new CborError("CBOR map contains a duplicate key");
          }
          seenKeys.add(key);
          result[key] = this.readItem(depth + 1);
        }
        return result;
      }
      case 6:
        throw new CborError("CBOR tags are not supported");
      case 7:
        return this.readSimple(additionalInfo);
      default:
        throw new CborError("Malformed CBOR major type");
    }
  }

  private readSimple(additionalInfo: number): unknown {
    switch (additionalInfo) {
      case 20:
        return false;
      case 21:
        return true;
      case 22:
        return null;
      case 27: {
        const bytes = this.readBytes(8);
        const value = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getFloat64(0, false);
        if (!Number.isFinite(value)) {
          throw new CborError("Decoded CBOR number must be finite");
        }
        if (Number.isInteger(value) && !Number.isSafeInteger(value)) {
          throw new CborError("Decoded CBOR integer is outside the safe range");
        }
        return value;
      }
      case 31:
        throw new CborError("CBOR break marker is not supported");
      default:
        throw new CborError("Unsupported CBOR simple value or floating-point width");
    }
  }

  /** 字符串/字节串/容器的长度项；indefinite-length（ai=31）直接拒绝。 */
  private readLength(additionalInfo: number, kind: string, limit: number): number {
    if (additionalInfo === 31) {
      throw new CborError(`Indefinite-length CBOR ${kind}s are not supported`);
    }
    const length = this.readArgument(additionalInfo);
    if (length > limit) {
      throw new CborError(`CBOR ${kind} length exceeds configured limit of ${limit}`);
    }
    return length;
  }

  /** 头部 additional information 的参数解码：内联或 1/2/4/8 字节大端宽度。 */
  private readArgument(additionalInfo: number): number {
    if (additionalInfo < 24) {
      return additionalInfo;
    }
    switch (additionalInfo) {
      case 24:
        return this.readByte();
      case 25: {
        const bytes = this.readBytes(2);
        return bytes[0]! * 0x100 + bytes[1]!;
      }
      case 26: {
        const bytes = this.readBytes(4);
        return (
          bytes[0]! * 0x1_000_000 + bytes[1]! * 0x1_0000 + bytes[2]! * 0x100 + bytes[3]!
        );
      }
      case 27: {
        const high = this.readArgument(26);
        const low = this.readArgument(26);
        // 超过 2^53 的整数无法在 JS 中精确表示，拒绝而不是丢精度。
        if (high > 0x1f_ffff) {
          throw new CborError("Decoded CBOR integer or length is outside the safe range");
        }
        return high * UINT32_BASE + low;
      }
      case 31:
        throw new CborError("Indefinite-length CBOR items are not supported");
      default:
        // 28/29/30 是 RFC 保留值，子集内永远非法。
        throw new CborError("Malformed CBOR additional information");
    }
  }

  private readByte(): number {
    if (this.offset >= this.bytes.byteLength) {
      throw new CborError("Truncated CBOR payload");
    }
    const value = this.bytes[this.offset]!;
    this.offset += 1;
    return value;
  }

  private readBytes(length: number): Uint8Array {
    if (length > this.bytes.byteLength - this.offset) {
      throw new CborError("Truncated CBOR payload");
    }
    const value = this.bytes.subarray(this.offset, this.offset + length);
    this.offset += length;
    return value;
  }
}

/** 解码严格 RFC 8949 子集中的恰好一个项；输入必须是完整的单条载荷。 */
export function decodeCbor(bytes: Uint8Array, options?: CborOptions): unknown {
  if (!(bytes instanceof Uint8Array)) {
    throw new TypeError("CBOR input must be a Uint8Array");
  }
  const resolved = resolveOptions(options);
  if (bytes.byteLength > resolved.maxByteLength) {
    throw new CborError(`CBOR byte length exceeds configured limit of ${resolved.maxByteLength}`);
  }
  return new CborReader(bytes, resolved).decode();
}
