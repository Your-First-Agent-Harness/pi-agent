/**
 * D86：字节连接抽象与连接状态。
 *
 * PI 源码对照：packages/server/src/connection.ts。
 * transport（unix socket、测试内存管道）只负责字节；协议层通过
 * ByteConnectionHandler 接收数据/关闭/错误回调，两者互不依赖具体 IO。
 */

import type { ClientMessage } from "../schemas.ts";
import type { ClientMessageDecoder } from "../codec.ts";
import type { MaybePromise } from "./types.ts";

/** 一条已建立的、有序的字节连接。 */
export interface ByteConnection {
  readonly closed: boolean;
  send(chunk: Uint8Array): Promise<void>;
  close(finalChunk?: Uint8Array): MaybePromise<void>;
}

export interface ByteConnectionHandler {
  onData(chunk: Uint8Array): void;
  onClose(): void;
  onError(error: Error): void;
}

export type ByteConnectionAcceptor = (connection: ByteConnection) => ByteConnectionHandler;

export type ConnectionStage =
  | "awaitingHello"
  | "handshaking"
  | "ready"
  | "closing"
  | "closed";

export interface ConnectionState {
  id: string;
  connection: ByteConnection;
  decoder: ClientMessageDecoder;
  sessionIds: Set<string>;
  stage: ConnectionStage;
  disconnected: boolean;
  handshakeComplete: boolean;
  pendingMessages: ClientMessage[];
  handshakeTimeout: unknown;
}

export function isTerminalConnection(state: ConnectionState): boolean {
  return state.disconnected || state.stage === "closing" || state.stage === "closed";
}
