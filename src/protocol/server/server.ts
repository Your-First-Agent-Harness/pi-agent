/**
 * D86：PiServer——连接生命周期、握手顺序与命令信封分派。
 *
 * PI 源码对照：packages/server/src/server.ts（教学裁剪：单监听器起步、
 * 去掉 listener 数组的部分恢复逻辑，保留握手状态机、版本协商、
 * hello_error 终帧、response 信封与 snapshot 广播联动）。
 *
 * 阶段机：awaitingHello → handshaking → ready；任何协议违规走
 * failProtocol：发一帧 hello_error 后关闭连接，未完成握手的请求
 * 永远不会触达会话层（未鉴权连接拒绝）。
 */

import { randomUUID } from "node:crypto";
import {
  PROTOCOL_VERSION,
  ProtocolValidationError,
  isSupportedProtocolVersion,
  type ClientHello,
  type ClientMessage,
  type ProtocolError,
  type RequestEnvelope,
  type ResponseEnvelope,
  type ServerHello,
  type ServerHelloError,
  type ServerMessage,
} from "../schemas.ts";
import { ClientMessageDecoder, encodeServerMessage } from "../codec.ts";
import { DEFAULT_MAX_FRAME_LENGTH } from "../framing.ts";
import {
  type ByteConnection,
  type ByteConnectionHandler,
  type ConnectionState,
  isTerminalConnection,
} from "./connection.ts";
import { PiServerError } from "./errors.ts";
import type { PiServerListener } from "./listener.ts";
import { LiveSessionManager } from "./sessions.ts";
import { ServerSnapshotPublisher } from "./snapshots.ts";
import type { SessionBackend } from "./types.ts";

const DEFAULT_HANDSHAKE_TIMEOUT_MS = 5_000;
const MAX_UINT32 = 0xffff_ffff;
const MAX_TIMER_DELAY_MS = 2_147_483_647;

/** 定时器接缝：测试注入手动 sink，生产默认走全局定时器。 */
export interface TimerSink {
  setTimeout(callback: () => void, delayMs: number): unknown;
  clearTimeout(handle: unknown): void;
}

const defaultTimerSink: TimerSink = {
  setTimeout: (callback, delayMs) => {
    const handle = setTimeout(callback, delayMs);
    handle.unref?.();
    return handle;
  },
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export interface PiServerOptions {
  listeners?: readonly PiServerListener[];
  serverId?: string;
  maxFrameLength?: number;
  handshakeTimeoutMs?: number;
  timer?: TimerSink;
  onError?: (error: Error) => void;
}

export class PiServer {
  readonly id: string;

  private readonly listeners: readonly PiServerListener[];
  private readonly maxFrameLength: number;
  private readonly handshakeTimeoutMs: number;
  private readonly timer: TimerSink;
  private readonly onError: ((error: Error) => void) | undefined;
  private readonly connections = new Set<ConnectionState>();
  private readonly sessions: LiveSessionManager;
  private readonly snapshots: ServerSnapshotPublisher;
  private closing = false;
  private started = false;

  constructor(backend: SessionBackend, options: PiServerOptions = {}) {
    const resolved = resolveOptions(options);
    this.listeners = options.listeners ?? [];
    this.id = options.serverId ?? randomUUID();
    this.maxFrameLength = resolved.maxFrameLength;
    this.handshakeTimeoutMs = resolved.handshakeTimeoutMs;
    this.timer = options.timer ?? defaultTimerSink;
    this.onError = options.onError;
    this.sessions = new LiveSessionManager({
      backend,
      isClosing: () => this.closing,
      sendMessage: (connection, message) => this.sendMessage(connection, message),
      closeConnection: (connection) => this.closeByteConnection(connection),
      disconnect: (connection) => this.disconnect(connection),
      broadcastServerSnapshot: () => {
        void this.snapshots.broadcast();
      },
      reportError: (error) => this.reportError(error),
    });
    this.snapshots = new ServerSnapshotPublisher({
      serverId: this.id,
      backend,
      connections: this.connections,
      isClosing: () => this.closing,
      listSessions: (connection) => this.sessions.listSummaries(connection),
      sendMessage: (connection, message) => this.sendMessage(connection, message),
      reportError: (error) => this.reportError(error),
    });
  }

  get addresses(): readonly string[] {
    return this.listeners.flatMap((listener) =>
      listener.address === undefined ? [] : [listener.address],
    );
  }

  async start(): Promise<this> {
    if (this.started) {
      throw new Error("PiServer is already started");
    }
    if (this.closing) {
      throw new Error("PiServer is closing or closed");
    }
    const started: PiServerListener[] = [];
    try {
      for (const listener of this.listeners) {
        await listener.start((connection) => this.accept(connection));
        started.push(listener);
      }
      this.started = true;
      return this;
    } catch (error) {
      this.closing = true;
      await Promise.allSettled(started.map((listener) => listener.close()));
      await this.closeServerState();
      throw error;
    }
  }

  /** 接受一条字节连接并返回它的协议处理器（传输层调用）。 */
  accept(connection: ByteConnection): ByteConnectionHandler {
    if (this.closing) {
      void this.closeByteConnection(connection);
      return {
        onData: () => {},
        onClose: () => {},
        onError: (error) => this.reportError(error),
      };
    }

    const state: ConnectionState = {
      id: randomUUID(),
      connection,
      decoder: new ClientMessageDecoder({ maxFrameLength: this.maxFrameLength }),
      sessionIds: new Set(),
      stage: "awaitingHello",
      disconnected: false,
      handshakeComplete: false,
      pendingMessages: [],
      handshakeTimeout: this.timer.setTimeout(() => {
        void this.failProtocol(state, {
          code: "invalid_request",
          message: "Handshake timeout",
        });
      }, this.handshakeTimeoutMs),
    };
    this.connections.add(state);

    return {
      onData: (chunk) => this.receive(state, chunk),
      onClose: () => this.transportClosed(state),
      onError: (error) => {
        this.reportError(error);
        void this.closeByteConnection(connection).then(() => this.disconnect(state));
      },
    };
  }

  async close(): Promise<void> {
    if (this.closing) {
      return;
    }
    this.closing = true;
    await Promise.all(this.listeners.map((listener) => listener.close()));
    await this.closeServerState();
    this.started = false;
  }

  private receive(state: ConnectionState, chunk: Uint8Array): void {
    if (isTerminalConnection(state)) {
      return;
    }
    let messages: ClientMessage[];
    try {
      messages = state.decoder.push(chunk);
    } catch (error) {
      void this.failProtocol(state, this.toProtocolError(error));
      return;
    }
    for (const message of messages) {
      if (isTerminalConnection(state)) {
        return;
      }
      this.dispatchMessage(state, message);
    }
  }

  private dispatchMessage(state: ConnectionState, message: ClientMessage): void {
    if (state.stage === "awaitingHello") {
      if (message.type !== "hello") {
        void this.failProtocol(state, {
          code: "invalid_request",
          message: "The first client message must be hello",
        });
        return;
      }
      state.stage = "handshaking";
      void this.finishHandshake(state, message).catch((error: unknown) =>
        this.failProtocol(state, this.toProtocolError(error)),
      );
      return;
    }

    if (message.type === "hello") {
      void this.failProtocol(state, {
        code: "invalid_request",
        message: "hello may only be sent as the first message",
      });
      return;
    }

    if (state.stage === "ready") {
      void this.handleRequest(state, message);
      return;
    }
    // handshaking 期间到达的请求：握手成功后补处理，失败则连接已关。
    if (state.stage === "handshaking") {
      state.pendingMessages.push(message);
    }
  }

  private async finishHandshake(state: ConnectionState, hello: ClientHello): Promise<void> {
    if (!isSupportedProtocolVersion(hello.version)) {
      await this.failProtocol(state, {
        code: "version",
        message: `Unsupported protocol version ${hello.version}; expected ${PROTOCOL_VERSION}`,
      });
      return;
    }

    const snapshot = await this.snapshots.get(undefined, state);
    if (this.closing || state.disconnected || state.stage !== "handshaking" || state.connection.closed) {
      return;
    }
    const serverHello: ServerHello = {
      type: "hello",
      version: PROTOCOL_VERSION,
      connectionId: state.id,
      snapshot,
    };
    const sent = await this.sendMessage(state, serverHello);
    if (sent && !state.disconnected && state.stage === "handshaking") {
      state.handshakeComplete = true;
      state.stage = "ready";
      this.timer.clearTimeout(state.handshakeTimeout);
      if (snapshot.revision !== this.snapshots.currentRevision) {
        const current = await this.snapshots.get(undefined, state);
        await this.sendMessage(state, {
          type: "event",
          event: { type: "server_snapshot", snapshot: current },
        });
      }
      const pending = state.pendingMessages.splice(0);
      for (const message of pending) {
        if (state.disconnected || state.stage !== "ready") break;
        if (message.type === "request") {
          await this.handleRequest(state, message);
        }
      }
    }
  }

  private async handleRequest(state: ConnectionState, envelope: RequestEnvelope): Promise<void> {
    try {
      const result = await this.sessions.executeCommand(state, envelope.request);
      const response: ResponseEnvelope = {
        type: "response",
        id: envelope.id,
        ok: true,
        result,
      };
      await this.sendMessage(state, response);
    } catch (error) {
      const response: ResponseEnvelope = {
        type: "response",
        id: envelope.id,
        ok: false,
        error: this.toProtocolError(error),
      };
      await this.sendMessage(state, response);
    }
  }

  private transportClosed(state: ConnectionState): void {
    if (!state.disconnected && state.stage !== "closing") {
      try {
        state.decoder.end();
      } catch (error) {
        this.reportError(error);
      }
    }
    void this.disconnect(state);
  }

  private async disconnect(state: ConnectionState): Promise<void> {
    if (state.disconnected) {
      return;
    }
    const handshakeComplete = state.handshakeComplete;
    state.disconnected = true;
    state.stage = "closed";
    this.timer.clearTimeout(state.handshakeTimeout);
    this.connections.delete(state);
    await this.sessions.disconnect(state);
    if (!this.closing && handshakeComplete) {
      void this.snapshots.broadcast();
    }
  }

  private async sendMessage(
    state: ConnectionState,
    message: ServerMessage,
  ): Promise<boolean> {
    if (state.disconnected || state.connection.closed) {
      return false;
    }
    let frame: Uint8Array;
    try {
      frame = encodeServerMessage(message, { maxFrameLength: this.maxFrameLength });
    } catch (error) {
      this.reportError(error);
      await this.closeByteConnection(state.connection);
      await this.disconnect(state);
      return false;
    }
    try {
      await state.connection.send(frame);
      return true;
    } catch (error) {
      this.reportError(error);
      await this.closeByteConnection(state.connection);
      await this.disconnect(state);
      return false;
    }
  }

  private async failProtocol(state: ConnectionState, error: ProtocolError): Promise<void> {
    if (state.disconnected || state.stage === "closing" || state.stage === "closed") {
      return;
    }
    state.stage = "closing";
    this.timer.clearTimeout(state.handshakeTimeout);
    const message: ServerHelloError = { type: "hello_error", error };
    let finalFrame: Uint8Array | undefined;
    try {
      finalFrame = encodeServerMessage(message, { maxFrameLength: this.maxFrameLength });
    } catch (encodeError) {
      this.reportError(encodeError);
    }
    await this.closeByteConnection(state.connection, finalFrame);
    await this.disconnect(state);
  }

  private async closeServerState(): Promise<void> {
    const connections = [...this.connections];
    for (const connection of connections) {
      connection.stage = "closing";
      this.timer.clearTimeout(connection.handshakeTimeout);
    }
    await Promise.all(
      connections.map((connection) => this.closeByteConnection(connection.connection)),
    );
    await Promise.all(connections.map((connection) => this.disconnect(connection)));
    await this.sessions.close();
    this.connections.clear();
  }

  private async closeByteConnection(
    connection: ByteConnection,
    finalChunk?: Uint8Array,
  ): Promise<void> {
    try {
      await connection.close(finalChunk);
    } catch (error) {
      this.reportError(error);
    }
  }

  private toProtocolError(error: unknown): ProtocolError {
    if (error instanceof PiServerError) {
      return error.details === undefined
        ? { code: error.code, message: error.message }
        : { code: error.code, message: error.message, details: error.details };
    }
    if (error instanceof ProtocolValidationError) {
      return { code: "invalid_request", message: error.message };
    }
    this.reportError(error);
    return { code: "invalid_request", message: "Internal server error" };
  }

  private reportError(error: unknown): void {
    try {
      this.onError?.(error instanceof Error ? error : new Error(String(error)));
    } catch {
      // 错误观察者不能影响服务端状态。
    }
  }
}

function resolveOptions(options: PiServerOptions): {
  maxFrameLength: number;
  handshakeTimeoutMs: number;
} {
  if (options.serverId === "") {
    throw new TypeError("PiServer serverId must not be empty");
  }
  const maxFrameLength = options.maxFrameLength ?? DEFAULT_MAX_FRAME_LENGTH;
  if (!Number.isSafeInteger(maxFrameLength) || maxFrameLength <= 0 || maxFrameLength > MAX_UINT32) {
    throw new TypeError(`PiServer maxFrameLength must be an integer between 1 and ${MAX_UINT32}`);
  }
  const handshakeTimeoutMs = options.handshakeTimeoutMs ?? DEFAULT_HANDSHAKE_TIMEOUT_MS;
  if (
    !Number.isSafeInteger(handshakeTimeoutMs) ||
    handshakeTimeoutMs <= 0 ||
    handshakeTimeoutMs > MAX_TIMER_DELAY_MS
  ) {
    throw new TypeError(
      `PiServer handshakeTimeoutMs must be an integer between 1 and ${MAX_TIMER_DELAY_MS}`,
    );
  }
  return { maxFrameLength, handshakeTimeoutMs };
}
