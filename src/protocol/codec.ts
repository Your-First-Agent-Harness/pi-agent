/**
 * D85：协议消息编解码与 Client/Server 增量解码器。
 *
 * PI 源码对照：packages/protocol/src/codec.ts。
 * 职责分层：schemas.ts 管「一条消息长什么样」，本文件管「字节流 ↔ 消息」：
 *   编码 = schema 校验 → CBOR → uint32-be 长度帧；
 *   解码 = FrameDecoder 切帧 → CBOR 解码 → schema 校验。
 * 任何一层失败都归一为 ProtocolValidationError（不回显脏载荷），
 * 解码器一旦失败进入 failed 态，拒绝继续吃字节，避免带着脏状态错位解析。
 *
 * 教学版在 PI 之上把握手顺序也收进解码器：client 首帧必须是 hello、
 * server 首帧必须是 hello 或 hello_error，违反顺序直接失败。
 */

import { decodeCbor, encodeCbor } from "./cbor/index.ts";
import {
  DEFAULT_MAX_FRAME_LENGTH,
  FrameDecoder,
  FrameError,
  assertCompleteFrame,
  encodeFrame,
  type FrameDecoderOptions,
} from "./framing.ts";
import {
  ProtocolValidationError,
  parseClientMessage,
  parseServerMessage,
  type ClientMessage,
  type ServerMessage,
} from "./schemas.ts";

export { ProtocolValidationError } from "./schemas.ts";
export type {
  ClientHello,
  ClientMessage,
  Command,
  EventEnvelope,
  RequestEnvelope,
  ResponseEnvelope,
  ServerHello,
  ServerHelloError,
  ServerMessage,
} from "./schemas.ts";

const MAX_ERROR_MESSAGE = 500;

/** 底层错误消息截断，防止不可信对端用超长报文灌爆日志。 */
function boundedErrorMessage(error: unknown): string {
  if (!(error instanceof Error)) {
    return "Unknown codec error";
  }
  return error.message.length <= MAX_ERROR_MESSAGE
    ? error.message
    : `${error.message.slice(0, MAX_ERROR_MESSAGE - 3)}...`;
}

function resolveMaxFrameLength(options?: FrameDecoderOptions): number {
  return options?.maxFrameLength ?? DEFAULT_MAX_FRAME_LENGTH;
}

function encodeProtocolMessage<T>(
  message: T,
  parse: (candidate: unknown) => T,
  kind: string,
  options?: FrameDecoderOptions,
): Uint8Array {
  // 先校验：不合法的对象根本不进入 CBOR 层。
  const validated = parse(message);
  try {
    const maxFrameLength = resolveMaxFrameLength(options);
    const frame = encodeFrame(encodeCbor(validated, { maxByteLength: maxFrameLength }));
    assertCompleteFrame(frame, { maxFrameLength });
    return frame;
  } catch (error) {
    if (error instanceof ProtocolValidationError) {
      throw error;
    }
    throw new ProtocolValidationError(
      `Unable to encode ${kind} protocol message: ${boundedErrorMessage(error)}`,
    );
  }
}

/** 校验并编码一条完整的 client 长度帧消息。 */
export function encodeClientMessage(
  message: ClientMessage,
  options?: FrameDecoderOptions,
): Uint8Array {
  return encodeProtocolMessage(message, parseClientMessage, "client", options);
}

/** 校验并编码一条完整的 server 长度帧消息。 */
export function encodeServerMessage(
  message: ServerMessage,
  options?: FrameDecoderOptions,
): Uint8Array {
  return encodeProtocolMessage(message, parseServerMessage, "server", options);
}

type HandshakeState = "await_hello" | "open" | "failed";

/**
 * 帧 → 消息的增量解码基类。
 * 子类通过 acceptMessage 实现各自的首帧握手顺序规则。
 */
abstract class ValidatedMessageDecoder<T> {
  private readonly frames: FrameDecoder;
  private readonly kind: string;
  private readonly maxFrameLength: number;
  private readonly parse: (candidate: unknown) => T;
  private state: HandshakeState = "await_hello";

  constructor(
    kind: string,
    parse: (candidate: unknown) => T,
    options?: FrameDecoderOptions,
  ) {
    this.frames = new FrameDecoder(options);
    this.kind = kind;
    this.maxFrameLength = resolveMaxFrameLength(options);
    this.parse = parse;
  }

  push(chunk: Uint8Array): T[] {
    if (this.state === "failed") {
      throw new ProtocolValidationError(`${this.kind} message decoder has failed`);
    }
    try {
      const messages: T[] = [];
      for (const frame of this.frames.push(chunk)) {
        const message = this.parse(
          decodeCbor(frame, { maxByteLength: this.maxFrameLength }),
        );
        this.state = this.acceptMessage(message, this.state);
        messages.push(message);
      }
      return messages;
    } catch (error) {
      this.state = "failed";
      if (error instanceof ProtocolValidationError) {
        throw error;
      }
      if (error instanceof FrameError) {
        throw new ProtocolValidationError(
          `Invalid ${this.kind} protocol framing: ${boundedErrorMessage(error)}`,
        );
      }
      throw new ProtocolValidationError(
        `Invalid ${this.kind} protocol frame: ${boundedErrorMessage(error)}`,
      );
    }
  }

  end(): void {
    if (this.state === "failed") {
      throw new ProtocolValidationError(`${this.kind} message decoder has failed`);
    }
    try {
      this.frames.end();
    } catch (error) {
      this.state = "failed";
      throw new ProtocolValidationError(
        `Invalid ${this.kind} protocol framing: ${boundedErrorMessage(error)}`,
      );
    }
  }

  protected abstract acceptMessage(message: T, state: HandshakeState): HandshakeState;
}

/** client 字节流解码：首帧必须 hello，其后只接受 request，且不允许第二次 hello。 */
export class ClientMessageDecoder extends ValidatedMessageDecoder<ClientMessage> {
  constructor(options?: FrameDecoderOptions) {
    super("client", parseClientMessage, options);
  }

  protected acceptMessage(message: ClientMessage, state: HandshakeState): HandshakeState {
    if (state === "await_hello") {
      if (message.type !== "hello") {
        throw new ProtocolValidationError(
          `client stream must start with a hello frame, got ${message.type}`,
        );
      }
      return "open";
    }
    if (message.type === "hello") {
      throw new ProtocolValidationError("client hello must be the only hello frame");
    }
    return "open";
  }
}

/** server 字节流解码：首帧必须 hello/hello_error；hello_error 后流即失败。 */
export class ServerMessageDecoder extends ValidatedMessageDecoder<ServerMessage> {
  constructor(options?: FrameDecoderOptions) {
    super("server", parseServerMessage, options);
  }

  protected acceptMessage(message: ServerMessage, state: HandshakeState): HandshakeState {
    if (state === "await_hello") {
      if (message.type === "hello") {
        return "open";
      }
      if (message.type === "hello_error") {
        return "failed";
      }
      throw new ProtocolValidationError(
        `server stream must start with a hello frame, got ${message.type}`,
      );
    }
    if (message.type === "hello" || message.type === "hello_error") {
      throw new ProtocolValidationError("server handshake frames are only allowed first");
    }
    return "open";
  }
}

export function createClientMessageDecoder(options?: FrameDecoderOptions): ClientMessageDecoder {
  return new ClientMessageDecoder(options);
}

export function createServerMessageDecoder(options?: FrameDecoderOptions): ServerMessageDecoder {
  return new ServerMessageDecoder(options);
}
