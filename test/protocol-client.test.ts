import { afterEach, describe, expect, it } from "vitest";
import {
  PiClient,
  PiClientServerError,
  PiDisconnectedError,
  PiServer,
  SessionNotFoundError,
  connectionTransportFactory,
  type CreateSessionOptions,
  type ModelMetadata,
  type SessionBackend,
  type SessionRuntime,
  type SessionRuntimeEvent,
  type SessionSnapshot,
  type SessionSummary,
} from "../src/protocol/index.ts";

function snapshot(id: string): SessionSnapshot {
  return {
    id,
    cwd: "/tmp/client",
    createdAt: 1,
    updatedAt: 1,
    phase: "idle",
    model: { provider: "faux", id: "demo" },
    thinkingLevel: "off",
    attached: false,
    locked: false,
    revision: 0,
    transcript: [],
    queuedSteer: [],
    queuedSteerCount: 0,
  };
}

class Runtime implements SessionRuntime {
  private readonly listeners = new Set<(event: SessionRuntimeEvent) => void>();
  private value: SessionSnapshot;
  private phase: SessionSnapshot["phase"] = "idle";

  constructor(id: string) { this.value = snapshot(id); }
  snapshot(): SessionSnapshot { return structuredClone(this.value); }
  getPhase(): SessionSnapshot["phase"] { return this.phase; }
  async prompt(input: { text: string }): Promise<void> {
    this.phase = "turn";
    for (const listener of this.listeners) listener({ type: "progress", progress: { text: input.text } });
    this.value = { ...this.value, updatedAt: this.value.updatedAt + 1, revision: this.value.revision + 1, transcript: [...this.value.transcript, { role: "user", text: input.text }] };
    this.phase = "idle";
    for (const listener of this.listeners) listener({ type: "snapshot" });
  }
  async steer(input: { text: string }): Promise<void> { this.value = { ...this.value, queuedSteer: [{ text: input.text }], queuedSteerCount: 1 }; }
  async abort(): Promise<void> { this.phase = "idle"; }
  async setModel(model: SessionSnapshot["model"]): Promise<void> { this.value = { ...this.value, model }; }
  async setThinking(thinkingLevel: SessionSnapshot["thinkingLevel"]): Promise<void> { this.value = { ...this.value, thinkingLevel }; }
  subscribe(listener: (event: SessionRuntimeEvent) => void): () => void { this.listeners.add(listener); return () => this.listeners.delete(listener); }
  async dispose(): Promise<void> {}
}

class Backend implements SessionBackend {
  readonly runtimes = new Map<string, Runtime>();
  readonly disposed = new Set<string>();
  readonly summaries: SessionSummary[] = [];
  readonly models: ModelMetadata[] = [];
  async listSessions(): Promise<SessionSummary[]> { return structuredClone(this.summaries); }
  async listModels(): Promise<ModelMetadata[]> { return this.models; }
  async createSession(options: CreateSessionOptions & { id: string }): Promise<SessionRuntime> {
    const runtime = new Runtime(options.id);
    this.runtimes.set(options.id, runtime);
    const value = runtime.snapshot();
    this.summaries.push({ ...value });
    return runtime;
  }
  async openSession(id: string): Promise<SessionRuntime> {
    const runtime = this.runtimes.get(id);
    if (!runtime) throw new SessionNotFoundError(`missing ${id}`);
    return runtime;
  }
}

async function setup(): Promise<{ client: PiClient; server: PiServer; backend: Backend }> {
  const backend = new Backend();
  const server = new PiServer(backend, { serverId: "client-test" });
  const client = new PiClient({ transportFactory: connectionTransportFactory((connection) => server.accept(connection)) });
  await client.connect();
  return { client, server, backend };
}

describe("PiClient (D87)", () => {
  const cleanups: Array<() => Promise<void>> = [];
  afterEach(async () => { await Promise.all(cleanups.splice(0).map((cleanup) => cleanup())); });

  it("connects, reconstructs the server snapshot, and lists sessions", async () => {
    const setupResult = await setup();
    cleanups.push(() => setupResult.client.dispose(), () => setupResult.server.close());
    expect(setupResult.client.connected).toBe(true);
    expect(setupResult.client.snapshot?.serverId).toBe("client-test");
    expect(await setupResult.client.listSessions()).toEqual([]);
  });

  it("creates an exclusive session handle and runs a remote prompt", async () => {
    const setupResult = await setup();
    cleanups.push(() => setupResult.client.dispose(), () => setupResult.server.close());
    const handle = await setupResult.client.createSession({ cwd: "/tmp/work" });
    expect(handle.attached).toBe(true);
    const events: string[] = [];
    handle.onEvent((event) => events.push(event.type));
    const result = await handle.prompt("hello from client");
    expect(result.transcript).toEqual([{ role: "user", text: "hello from client" }]);
    expect(events).toContain("session_progress");
    expect(handle.snapshot?.revision).toBe(1);
    await handle.dispose();
    expect(handle.attached).toBe(false);
  });

  it("enforces exclusive/shared lease ownership and normalizes server errors", async () => {
    const setupResult = await setup();
    cleanups.push(() => setupResult.client.dispose(), () => setupResult.server.close());
    const exclusive = await setupResult.client.createSession();
    await expect(setupResult.client.attachSession(exclusive.id)).rejects.toBeInstanceOf(Error);
    await expect(setupResult.client.attachSession("missing")).rejects.toBeInstanceOf(PiClientServerError);
    await exclusive.dispose();
  });

  it("rejects requests after disconnect and allows a clean reconnect", async () => {
    const setupResult = await setup();
    cleanups.push(() => setupResult.client.dispose(), () => setupResult.server.close());
    setupResult.client.disconnect("test disconnect");
    await expect(setupResult.client.listSessions()).rejects.toBeInstanceOf(PiDisconnectedError);
    await expect(setupResult.client.reconnect()).resolves.toMatchObject({ serverId: "client-test" });
    expect(setupResult.client.connected).toBe(true);
  });
});
