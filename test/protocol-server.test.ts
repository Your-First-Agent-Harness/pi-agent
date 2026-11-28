import { afterEach, describe, expect, it } from "vitest";
import {
  PiServer,
  SessionNotFoundError,
  type ByteConnection,
  type ByteConnectionHandler,
  type CreateSessionOptions,
  type SessionBackend,
  type SessionRuntime,
  type SessionRuntimeEvent,
} from "../src/protocol/server/index.ts";
import {
  ServerMessageDecoder,
  encodeClientMessage,
  encodeFrame,
  type ClientMessage,
  type ModelMetadata,
  type ServerMessage,
  type SessionPhase,
  type SessionSnapshot,
  type SessionSummary,
} from "../src/protocol/index.ts";
import type { TimerSink } from "../src/protocol/server/server.ts";

// ---------------------------------------------------------------------------
// 内存管道：一对 ByteConnection，异步投递，模拟 socket 语义但不触网
// ---------------------------------------------------------------------------

class PipeConnection implements ByteConnection {
  closed = false;
  private peer: PipeConnection | undefined;
  private handler: ByteConnectionHandler | undefined;

  static pair(): [PipeConnection, PipeConnection] {
    const left = new PipeConnection();
    const right = new PipeConnection();
    left.peer = right;
    right.peer = left;
    return [left, right];
  }

  attach(handler: ByteConnectionHandler): void {
    this.handler = handler;
  }

  async send(chunk: Uint8Array): Promise<void> {
    const peer = this.peer;
    if (!peer || peer.closed) {
      throw new Error("peer connection is closed");
    }
    const copy = chunk.slice();
    queueMicrotask(() => peer.handler?.onData(copy));
  }

  async close(finalChunk?: Uint8Array): Promise<void> {
    if (this.closed) {
      return;
    }
    if (finalChunk && finalChunk.byteLength > 0) {
      const peer = this.peer;
      if (peer && !peer.closed) {
        const copy = finalChunk.slice();
        queueMicrotask(() => peer.handler?.onData(copy));
      }
    }
    this.closed = true;
    const peer = this.peer;
    queueMicrotask(() => {
      if (peer && !peer.closed) {
        peer.closed = true;
        peer.handler?.onClose();
      }
    });
  }
}

const flush = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

async function waitUntil(predicate: () => boolean, attempts = 50): Promise<void> {
  for (let index = 0; index < attempts; index += 1) {
    if (predicate()) {
      return;
    }
    await flush();
  }
  throw new Error(`condition not reached before timeout; attempts=${attempts}`);
}

// ---------------------------------------------------------------------------
// 手动定时器：握手超时由测试显式触发，不真实等待
// ---------------------------------------------------------------------------

class ManualTimer implements TimerSink {
  private readonly callbacks = new Map<unknown, () => void>();
  private sequence = 0;

  setTimeout(callback: () => void): unknown {
    const handle = ++this.sequence;
    this.callbacks.set(handle, callback);
    return handle;
  }

  clearTimeout(handle: unknown): void {
    this.callbacks.delete(handle);
  }

  fireTimeout(handle: unknown): void {
    const callback = this.callbacks.get(handle);
    this.callbacks.delete(handle);
    callback?.();
  }

  get pendingCount(): number {
    return this.callbacks.size;
  }
}

// ---------------------------------------------------------------------------
// 假后端 / 假运行时
// ---------------------------------------------------------------------------

function baseSnapshot(id: string): SessionSnapshot {
  return {
    id,
    cwd: "/tmp/demo",
    createdAt: 100,
    updatedAt: 100,
    phase: "idle",
    model: { provider: "faux", id: "example" },
    thinkingLevel: "off",
    attached: false,
    locked: false,
    revision: 0,
    transcript: [],
    queuedSteer: [],
    queuedSteerCount: 0,
  };
}

class FakeRuntime implements SessionRuntime {
  private readonly listeners = new Set<(event: SessionRuntimeEvent) => void>();
  private phase: SessionPhase = "idle";
  private data: SessionSnapshot;

  constructor(seed: SessionSnapshot) {
    this.data = seed;
  }

  snapshot(): SessionSnapshot {
    return structuredClone(this.data);
  }

  getPhase(): SessionPhase {
    return this.phase;
  }

  async prompt(input: { text: string }): Promise<void> {
    this.phase = "turn";
    this.emit({ type: "progress", progress: { kind: "text_delta", text: input.text } });
    this.data = {
      ...this.data,
      phase: "idle",
      updatedAt: this.data.updatedAt + 1,
      transcript: [...this.data.transcript, { role: "user", text: input.text }],
    };
    this.phase = "idle";
    this.emit({ type: "snapshot" });
  }

  async steer(input: { text: string }): Promise<void> {
    this.data = { ...this.data, queuedSteerCount: 1, queuedSteer: [{ text: input.text }] };
    this.emit({ type: "snapshot" });
  }

  async abort(): Promise<void> {
    this.phase = "idle";
    this.emit({ type: "snapshot" });
  }

  async setModel(model: SessionSnapshot["model"]): Promise<void> {
    this.data = { ...this.data, model };
    this.emit({ type: "snapshot" });
  }

  async setThinking(level: SessionSnapshot["thinkingLevel"]): Promise<void> {
    this.data = { ...this.data, thinkingLevel: level };
    this.emit({ type: "snapshot" });
  }

  subscribe(listener: (event: SessionRuntimeEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async dispose(): Promise<void> {
    this.disposed = true;
  }

  disposed = false;

  private emit(event: SessionRuntimeEvent): void {
    for (const listener of this.listeners) {
      listener(event);
    }
  }
}

class FakeBackend implements SessionBackend {
  readonly runtimes = new Map<string, FakeRuntime>();
  readonly stored: SessionSummary[] = [];
  readonly disposed = new Set<string>();
  models: ModelMetadata[] = [];
  failOpen: string | undefined;

  async listSessions(): Promise<SessionSummary[]> {
    return structuredClone(this.stored);
  }

  async listModels(): Promise<ModelMetadata[]> {
    return this.models;
  }

  async createSession(options: CreateSessionOptions): Promise<SessionRuntime> {
    const runtime = new FakeRuntime(baseSnapshot(options.id));
    const originalDispose = runtime.dispose.bind(runtime);
    runtime.dispose = async () => {
      await originalDispose();
      this.disposed.add(options.id);
    };
    this.runtimes.set(options.id, runtime);
    const snapshot = runtime.snapshot();
    this.stored.push({
      id: snapshot.id,
      name: options.name,
      cwd: options.cwd ?? snapshot.cwd,
      createdAt: snapshot.createdAt,
      updatedAt: snapshot.updatedAt,
      phase: snapshot.phase,
      model: options.model ?? snapshot.model,
      thinkingLevel: options.thinkingLevel ?? snapshot.thinkingLevel,
      attached: false,
      locked: false,
    });
    return runtime;
  }

  async openSession(sessionId: string): Promise<SessionRuntime> {
    if (this.failOpen === sessionId) {
      throw new SessionNotFoundError(`no such session: ${sessionId}`);
    }
    const runtime = this.runtimes.get(sessionId);
    if (!runtime) {
      throw new SessionNotFoundError(`no such session: ${sessionId}`);
    }
    return runtime;
  }
}

// ---------------------------------------------------------------------------
// 测试客户端
// ---------------------------------------------------------------------------

interface TestClient {
  send(message: ClientMessage): Promise<void>;
  sendRaw(bytes: Uint8Array): Promise<void>;
  messages: ServerMessage[];
  decoder: ServerMessageDecoder;
  decoderError?: unknown;
  connection: PipeConnection;
  close(): Promise<void>;
}

async function connectClient(server: PiServer): Promise<TestClient> {
  const [clientEnd, serverEnd] = PipeConnection.pair();
  const handler = server.accept(serverEnd);
  serverEnd.attach(handler);
  const decoder = new ServerMessageDecoder();
  const messages: ServerMessage[] = [];
  clientEnd.attach({
    onData: (chunk) => {
      try {
        messages.push(...decoder.push(chunk));
      } catch (error) {
        void error;
        void clientEnd.close();
      }
    },
    onClose: () => {},
    onError: () => {},
  });
  return {
    send: (message) => clientEnd.send(encodeClientMessage(message)),
    sendRaw: (bytes) => clientEnd.send(bytes),
    messages,
    decoder,
    connection: clientEnd,
    close: () => clientEnd.close(),
  };
}

async function handshake(client: TestClient, version = 1): Promise<void> {
  await client.send({ type: "hello", version });
  await waitUntil(() => client.messages.length > 0);
}

describe("PiServer handshake (D86)", () => {
  const servers: PiServer[] = [];
  afterEach(async () => {
    await Promise.all(servers.splice(0).map((server) => server.close()));
  });

  function makeServer(backend = new FakeBackend(), timer = new ManualTimer()): {
    server: PiServer;
    timer: ManualTimer;
  } {
    const server = new PiServer(backend, { serverId: "srv-test", timer });
    servers.push(server);
    return { server, timer };
  }

  it("completes a version-1 handshake with an authoritative snapshot", async () => {
    const { server } = makeServer();
    const client = await connectClient(server);
    await handshake(client);
    const hello = client.messages[0]!;
    expect(hello.type).toBe("hello");
    if (hello.type !== "hello") {
      throw new Error("unreachable");
    }
    expect(hello.version).toBe(1);
    expect(hello.snapshot.serverId).toBe("srv-test");
    expect(hello.snapshot.revision).toBe(0);
    expect(client.connection.closed).toBe(false);
  });

  it("rejects unsupported versions with a version hello_error and closes", async () => {
    const { server } = makeServer();
    const client = await connectClient(server);
    await client.send({ type: "hello", version: 99 });
    await waitUntil(() => client.connection.closed);
    const message = client.messages[0]!;
    expect(message).toMatchObject({
      type: "hello_error",
      error: { code: "version" },
    });
  });

  it("refuses an unauthenticated request before hello", async () => {
    const { server } = makeServer();
    const client = await connectClient(server);
    await client.send({ type: "request", id: "r-1", request: { command: "list" } });
    await waitUntil(() => client.connection.closed);
    expect(client.messages[0]).toMatchObject({
      type: "hello_error",
      error: { code: "invalid_request" },
    });
  });

  it("rejects malformed frames and duplicate hellos", async () => {
    const { server } = makeServer();
    const malformed = await connectClient(server);
    await malformed.sendRaw(encodeFrame(Uint8Array.of(0xff)));
    await waitUntil(() => malformed.connection.closed);
    expect(malformed.messages[0]?.type).toBe("hello_error");

    const doubleHello = await connectClient(server);
    await handshake(doubleHello);
    await doubleHello.sendRaw(encodeClientMessage({ type: "hello", version: 1 }));
    await waitUntil(() => doubleHello.connection.closed);
    expect(doubleHello.connection.closed).toBe(true);
  });

  it("fires the handshake timeout when no hello arrives", async () => {
    const timer = new ManualTimer();
    const { server } = makeServer(new FakeBackend(), timer);
    const client = await connectClient(server);
    expect(timer.pendingCount).toBe(1);
    // 唯一的待触发定时器（sequence 从 1 开始）即握手超时
    timer.fireTimeout(1);
    await waitUntil(() => client.connection.closed);
    expect(client.messages[0]).toMatchObject({
      type: "hello_error",
      error: { message: "Handshake timeout" },
    });
  });

  it("validates constructor options", () => {
    expect(() => new PiServer(new FakeBackend(), { maxFrameLength: 0 })).toThrow(TypeError);
    expect(
      () => new PiServer(new FakeBackend(), { handshakeTimeoutMs: -1 }),
    ).toThrow(TypeError);
    expect(() => new PiServer(new FakeBackend(), { serverId: "" })).toThrow(TypeError);
  });
});

describe("PiServer sessions and snapshot authority (D86)", () => {
  const servers: PiServer[] = [];
  afterEach(async () => {
    await Promise.all(servers.splice(0).map((server) => server.close()));
  });

  async function startedServer(backend = new FakeBackend()): Promise<{
    server: PiServer;
    backend: FakeBackend;
  }> {
    const server = new PiServer(backend, { serverId: "srv-test", onError: () => {} });
    servers.push(server);
    return { server, backend };
  }

  function snapshotEvents(client: TestClient): ServerMessage[] {
    return client.messages.filter(
      (message) => message.type === "event" && message.event.type === "server_snapshot",
    );
  }

  it("broadcasts identical authoritative snapshots to two connected clients", async () => {
    const { server } = await startedServer();
    const alpha = await connectClient(server);
    const beta = await connectClient(server);
    await handshake(alpha);
    await handshake(beta);
    await flush();
    await flush();

    alpha.messages.length = 0;
    beta.messages.length = 0;

    await alpha.send({
      type: "request",
      id: "r-1",
      request: { command: "create", cwd: "/tmp/work" },
    });
    await waitUntil(() => {
      const response = alpha.messages.find((m) => m.type === "response");
      return response !== undefined && snapshotEvents(beta).length > 0;
    }, 5).catch((error: unknown) => {
      throw new Error(`${String(error)} alpha=${JSON.stringify(alpha.messages)} beta=${JSON.stringify(beta.messages)} betaClosed=${beta.connection.closed} betaDecoderError=${String(beta.decoderError)}`);
    });

    const createResponse = alpha.messages.find((m) => m.type === "response");
    expect(createResponse).toMatchObject({ type: "response", ok: true });
    const alphaBroadcast = snapshotEvents(alpha).at(-1)!;
    const betaBroadcast = snapshotEvents(beta).at(-1)!;
    expect(alphaBroadcast).toMatchObject({
      type: "event",
      event: { type: "server_snapshot", snapshot: { revision: 1 } },
    });
    expect(betaBroadcast).toMatchObject({
      type: "event",
      event: { type: "server_snapshot", snapshot: { revision: 1 } },
    });
    if (alphaBroadcast.type !== "event" || betaBroadcast.type !== "event") {
      throw new Error("unreachable");
    }
    expect(alphaBroadcast.event).toMatchObject({ type: "server_snapshot" });
    if (alphaBroadcast.event.type !== "server_snapshot") {
      throw new Error("unreachable");
    }
    expect(alphaBroadcast.event.snapshot.sessions).toHaveLength(1);
    expect(alphaBroadcast.event.snapshot.revision).toBeGreaterThan(0);
  });

  it("tracks attachment per connection and gates session commands", async () => {
    const { server } = await startedServer();
    const alpha = await connectClient(server);
    const beta = await connectClient(server);
    await handshake(alpha);
    await handshake(beta);

    await alpha.send({ type: "request", id: "c", request: { command: "create" } });
    await waitUntil(() => alpha.messages.some((m) => m.type === "response"));
    const created = alpha.messages.find((m) => m.type === "response");
    if (!created || created.type !== "response" || !created.ok) {
      throw new Error("create failed");
    }
    const result = created.result as { session: SessionSnapshot };
    const sessionId = result.session.id;

    // 未 attach 的连接不能操作会话
    await beta.send({
      type: "request",
      id: "p-denied",
      request: { command: "prompt", sessionId, text: "hi" },
    });
    await waitUntil(() =>
      beta.messages.some((m) => m.type === "response" && m.id === "p-denied"),
    );
    expect(
      beta.messages.find((m) => m.type === "response" && m.id === "p-denied"),
    ).toMatchObject({ ok: false, error: { code: "invalid_request" } });

    // beta 自己的 list 看到 attached:false，attach 后变 true
    await beta.send({ type: "request", id: "l1", request: { command: "list" } });
    await waitUntil(() => beta.messages.some((m) => m.type === "response" && m.id === "l1"));
    const listBefore = beta.messages.find((m) => m.type === "response" && m.id === "l1");
    if (!listBefore || listBefore.type !== "response" || !listBefore.ok) {
      throw new Error("list failed");
    }
    expect((listBefore.result as { sessions: SessionSummary[] }).sessions[0]?.attached).toBe(false);

    await beta.send({
      type: "request",
      id: "a",
      request: { command: "attach", sessionId },
    });
    await waitUntil(() => beta.messages.some((m) => m.type === "response" && m.id === "a"));
    const attachResponse = beta.messages.find((m) => m.type === "response" && m.id === "a");
    expect(attachResponse).toMatchObject({ ok: true });
    if (!attachResponse || attachResponse.type !== "response" || !attachResponse.ok) {
      throw new Error("attach failed");
    }
    expect((attachResponse.result as { session: SessionSnapshot }).session.attached).toBe(true);
  });

  it("maps backend not_found into a protocol error response", async () => {
    const backend = new FakeBackend();
    backend.failOpen = "ghost";
    const { server } = await startedServer(backend);
    const client = await connectClient(server);
    await handshake(client);
    await client.send({
      type: "request",
      id: "r-x",
      request: { command: "attach", sessionId: "ghost" },
    });
    await waitUntil(() =>
      client.messages.some((m) => m.type === "response" && m.id === "r-x"),
    );
    expect(client.messages.find((m) => m.type === "response" && m.id === "r-x")).toMatchObject({
      ok: false,
      error: { code: "not_found" },
    });
  });

  it("delivers progress events without bumping snapshot revision", async () => {
    const { server } = await startedServer();
    const client = await connectClient(server);
    await handshake(client);
    await client.send({ type: "request", id: "c", request: { command: "create" } });
    await waitUntil(() => client.messages.some((m) => m.type === "response" && m.id === "c"));
    const created = client.messages.find((m) => m.type === "response" && m.id === "c");
    if (!created || created.type !== "response" || !created.ok) {
      throw new Error("create failed");
    }
    const sessionId = (created.result as { session: SessionSnapshot }).session.id;

    const revisionBefore = snapshotEvents(client).at(-1);
    const beforeRevision =
      revisionBefore?.type === "event" &&
      revisionBefore.event.type === "server_snapshot"
        ? revisionBefore.event.snapshot.revision
        : -1;

    await client.send({
      type: "request",
      id: "p",
      request: { command: "prompt", sessionId, text: "hello" },
    });
    await waitUntil(() =>
      client.messages.some(
        (m) =>
          m.type === "event" &&
          m.event.type === "session_progress" &&
          m.event.sessionId === sessionId,
      ),
    );
    const progress = client.messages.find(
      (m) => m.type === "event" && m.event.type === "session_progress",
    );
    expect(progress).toMatchObject({
      event: { progress: { kind: "text_delta", text: "hello" } },
    });

    // progress 是临时提示：到达这一刻没有任何更高 revision 的 server_snapshot
    const maxRevisionAtProgress = Math.max(
      ...snapshotEvents(client).map((m) =>
        m.type === "event" && m.event.type === "server_snapshot"
          ? m.event.snapshot.revision
          : -1,
      ),
    );
    expect(maxRevisionAtProgress).toBe(beforeRevision);

    await waitUntil(() => client.messages.some((m) => m.type === "response" && m.id === "p"));
    const response = client.messages.find((m) => m.type === "response" && m.id === "p");
    expect(response).toMatchObject({ ok: true });
    // 会话仍被持有，不会触发回收广播：server 级 revision 全程不变
    const maxRevisionAfter = Math.max(
      ...snapshotEvents(client).map((m) =>
        m.type === "event" && m.event.type === "server_snapshot"
          ? m.event.snapshot.revision
          : -1,
      ),
    );
    expect(maxRevisionAfter).toBe(beforeRevision);
  });

  it("cleans up idle unattached sessions and closes clients on server shutdown", async () => {
    const { server, backend } = await startedServer();
    const client = await connectClient(server);
    await handshake(client);
    await client.send({ type: "request", id: "c", request: { command: "create" } });
    await waitUntil(() => client.messages.some((m) => m.type === "response" && m.id === "c"));
    const created = client.messages.find((m) => m.type === "response" && m.id === "c");
    if (!created || created.type !== "response" || !created.ok) {
      throw new Error("create failed");
    }
    const sessionId = (created.result as { session: SessionSnapshot }).session.id;
    await client.send({
      type: "request",
      id: "d",
      request: { command: "detach", sessionId },
    });
    await waitUntil(() => client.messages.some((m) => m.type === "response" && m.id === "d"));
    await flush();
    // 空闲且无连接：运行时已被回收（manager 删除 live 条目并调用 dispose）
    expect(backend.disposed.has(sessionId)).toBe(true);

    await server.close();
    await waitUntil(() => client.connection.closed);
  });
});
