/**
 * D84：uint32 大端长度前缀帧与增量帧解码器。
 *
 * PI 源码对照：packages/protocol/src/framing.ts。
 * 线上一条消息 = 4 字节大端无符号长度 + 对应字节数的 CBOR 载荷。
 * TCP/unix socket 只保证字节流，不保证消息边界：一次 recv 可能只有半条帧，
 * 也可能粘了三条帧。FrameDecoder 吃任意分片，吐出完整载荷；
 * 长度在读完 4 字节头的那一刻先校验，超限立刻失败，绝不为超限帧缓冲载荷。
 */

import { MAX_UINT32 } from "./cbor/options.ts";

const FRAME_HEADER_LENGTH = 4;
/** 载荷块大小：把小块分片攒进 64KiB 块，避免百万级 1 字节分片撑爆块数组。 */
const PAYLOAD_BLOCK_SIZE = 64 * 1024;

/** 单帧载荷的默认上限，与 CBOR 默认字节限制对齐。 */
export const DEFAULT_MAX_FRAME_LENGTH = 16 * 1024 * 1024;

export interface FrameDecoderOptions {
  maxFrameLength?: number;
}

export class FrameError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FrameError";
  }
}

type DecoderState = "open" | "ended" | "failed";

function resolveMaxFrameLength(options?: FrameDecoderOptions): number {
  const value = options?.maxFrameLength ?? DEFAULT_MAX_FRAME_LENGTH;
  if (!Number.isSafeInteger(value) || value < 0 || value > MAX_UINT32) {
    throw new RangeError(`maxFrameLength must be an integer between 0 and ${MAX_UINT32}`);
  }
  return value;
}

/** 给载荷加上 4 字节大端长度前缀。 */
export function encodeFrame(payload: Uint8Array): Uint8Array {
  if (!(payload instanceof Uint8Array)) {
    throw new TypeError("Frame payload must be a Uint8Array");
  }
  if (payload.byteLength > MAX_UINT32) {
    throw new RangeError("Frame payload exceeds the unsigned 32-bit length limit");
  }
  const frame = new Uint8Array(FRAME_HEADER_LENGTH + payload.byteLength);
  const length = payload.byteLength;
  frame[0] = length >>> 24;
  frame[1] = length >>> 16;
  frame[2] = length >>> 8;
  frame[3] = length;
  frame.set(payload, FRAME_HEADER_LENGTH);
  return frame;
}

/** 断言一段字节恰好是一条完整且未超限的帧（测试与同步路径用）。 */
export function assertCompleteFrame(frame: Uint8Array, options?: FrameDecoderOptions): void {
  if (!(frame instanceof Uint8Array)) {
    throw new TypeError("Frame must be a Uint8Array");
  }
  if (frame.byteLength < FRAME_HEADER_LENGTH) {
    throw new FrameError("Frame does not contain a complete length prefix");
  }
  const length = readFrameLength(frame);
  const maxFrameLength = resolveMaxFrameLength(options);
  if (length > maxFrameLength) {
    throw new FrameError(`Frame length ${length} exceeds configured limit of ${maxFrameLength}`);
  }
  if (frame.byteLength !== FRAME_HEADER_LENGTH + length) {
    throw new FrameError("Frame must contain exactly one complete payload");
  }
}

function readFrameLength(header: Uint8Array): number {
  return (
    header[0]! * 0x1_000_000 + header[1]! * 0x1_0000 + header[2]! * 0x100 + header[3]!
  );
}

/**
 * 增量帧解码器：push 任意大小的 chunk，返回本次凑齐的零到多条载荷。
 * 一旦失败进入 failed 态，后续 push/end 直接抛错（防止带着脏状态继续解析）。
 */
export class FrameDecoder {
  private readonly header = new Uint8Array(FRAME_HEADER_LENGTH);
  private headerLength = 0;
  private readonly maxFrameLength: number;
  private payloadBlocks: Uint8Array[] = [];
  private currentBlock: Uint8Array | undefined;
  private currentBlockLength = 0;
  private expectedPayloadLength: number | undefined;
  private payloadLength = 0;
  private state: DecoderState = "open";

  constructor(options?: FrameDecoderOptions) {
    this.maxFrameLength = resolveMaxFrameLength(options);
  }

  push(chunk: Uint8Array): Uint8Array[] {
    if (this.state === "ended") {
      throw new FrameError("Frame decoder has ended");
    }
    if (this.state === "failed") {
      throw new FrameError("Frame decoder has failed");
    }
    if (!(chunk instanceof Uint8Array)) {
      throw new TypeError("Frame chunk must be a Uint8Array");
    }

    const frames: Uint8Array[] = [];
    let chunkOffset = 0;
    while (chunkOffset < chunk.byteLength) {
      // 阶段一：凑齐 4 字节长度头，头不全时不碰任何载荷。
      if (this.expectedPayloadLength === undefined) {
        const headerBytes = Math.min(
          FRAME_HEADER_LENGTH - this.headerLength,
          chunk.byteLength - chunkOffset,
        );
        this.header.set(chunk.subarray(chunkOffset, chunkOffset + headerBytes), this.headerLength);
        this.headerLength += headerBytes;
        chunkOffset += headerBytes;
        if (this.headerLength < FRAME_HEADER_LENGTH) {
          continue;
        }

        const frameLength = readFrameLength(this.header);
        this.headerLength = 0;
        // 先校验再缓冲：超限帧不允许占用任何载荷内存。
        if (frameLength > this.maxFrameLength) {
          this.fail(`Frame length ${frameLength} exceeds configured limit of ${this.maxFrameLength}`);
        }
        if (frameLength === 0) {
          frames.push(new Uint8Array());
          continue;
        }
        this.expectedPayloadLength = frameLength;
        this.resetPayloadBuffer();
      }

      const expected = this.expectedPayloadLength;
      if (expected === undefined) {
        continue;
      }

      // 阶段二：把分片攒进定长块，直到凑满预期长度。
      while (chunkOffset < chunk.byteLength && this.payloadLength < expected) {
        let block = this.currentBlock;
        if (block === undefined || this.currentBlockLength === block.byteLength) {
          block = new Uint8Array(Math.min(PAYLOAD_BLOCK_SIZE, expected - this.payloadLength));
          this.payloadBlocks.push(block);
          this.currentBlock = block;
          this.currentBlockLength = 0;
        }
        const copyLength = Math.min(
          block.byteLength - this.currentBlockLength,
          chunk.byteLength - chunkOffset,
        );
        block.set(chunk.subarray(chunkOffset, chunkOffset + copyLength), this.currentBlockLength);
        this.currentBlockLength += copyLength;
        this.payloadLength += copyLength;
        chunkOffset += copyLength;
      }

      if (this.payloadLength === expected) {
        frames.push(this.takePayload(expected));
        this.expectedPayloadLength = undefined;
        this.resetPayloadBuffer();
      }
    }
    return frames;
  }

  /** 流结束时必须没有半截头或半截载荷，否则是截断帧。 */
  end(): void {
    if (this.state === "ended") {
      throw new FrameError("Frame decoder has ended");
    }
    if (this.state === "failed") {
      throw new FrameError("Frame decoder has failed");
    }
    if (this.headerLength !== 0 || this.expectedPayloadLength !== undefined) {
      this.fail("Truncated frame at end of stream");
    }
    this.state = "ended";
  }

  private resetPayloadBuffer(): void {
    this.payloadBlocks = [];
    this.currentBlock = undefined;
    this.currentBlockLength = 0;
    this.payloadLength = 0;
  }

  private takePayload(expectedLength: number): Uint8Array {
    if (this.payloadBlocks.length === 1) {
      return this.payloadBlocks[0]!;
    }
    const payload = new Uint8Array(expectedLength);
    let offset = 0;
    for (const block of this.payloadBlocks) {
      payload.set(block, offset);
      offset += block.byteLength;
    }
    return payload;
  }

  private fail(message: string): never {
    this.state = "failed";
    this.headerLength = 0;
    this.expectedPayloadLength = undefined;
    this.resetPayloadBuffer();
    throw new FrameError(message);
  }
}
