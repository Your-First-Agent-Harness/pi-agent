/**
 * D83–D89：pi-protocol 教学实现的桶导出。
 * CBOR 子集编解码（D83/D84）、长度帧（D84）、消息 schema 与增量解码器（D85）、
 * RPC server（D86）、RPC client（D87）陆续挂到这里。
 */
export * from "./cbor/index.ts";
export * from "./framing.ts";
export * from "./schemas.ts";
export * from "./codec.ts";
export * from "./server/index.ts";
export {
  PiClient,
  type PiClientOptions,
  type ConnectionStateChange,
  type CreateSessionOptions as ClientCreateSessionOptions,
} from "./client/index.ts";
export {
  PiServerError as PiClientServerError,
  PiDisconnectedError,
  PiClientDisposedError,
  PiSessionOwnershipError,
  PiSessionDetachedError,
  SessionHandle,
  type SessionLeaseMode,
  type AcquireSessionOptions,
  type ByteTransport,
  type ByteTransportFactory,
  connectionTransportFactory,
} from "./client/index.ts";
