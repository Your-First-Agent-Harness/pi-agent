/** D88 G4 验收：离线串起 D86 server、D87 client、snapshot 与远程 prompt。 */
import { PiClient, PiServer, connectionTransportFactory, type CreateSessionOptions, type ModelMetadata, type SessionBackend, type SessionRuntime, type SessionRuntimeEvent, type SessionSnapshot, type SessionSummary } from "../src/protocol/index.ts";

function assert(condition: unknown, label: string): asserts condition {
  if (!condition) { console.error(`✗ ${label}`); process.exitCode = 1; return; }
  console.log(`✓ ${label}`);
}

class Runtime implements SessionRuntime {
  private readonly listeners = new Set<(event: SessionRuntimeEvent) => void>();
  private value: SessionSnapshot;
  constructor(id: string) { this.value = { id, cwd: "/tmp/g4", createdAt: 1, updatedAt: 1, phase: "idle", model: { provider: "faux", id: "demo" }, thinkingLevel: "off", attached: false, locked: false, revision: 0, transcript: [], queuedSteer: [], queuedSteerCount: 0 }; }
  snapshot(): SessionSnapshot { return structuredClone(this.value); }
  getPhase(): SessionSnapshot["phase"] { return this.value.phase; }
  async prompt(input: { text: string }): Promise<void> { for (const listener of this.listeners) listener({ type: "progress", progress: { text: input.text } }); this.value = { ...this.value, revision: this.value.revision + 1, updatedAt: this.value.updatedAt + 1, transcript: [...this.value.transcript, { role: "user", text: input.text }] }; for (const listener of this.listeners) listener({ type: "snapshot" }); }
  async steer(input: { text: string }): Promise<void> { this.value = { ...this.value, queuedSteer: [{ text: input.text }], queuedSteerCount: 1 }; }
  async abort(): Promise<void> {}
  async setModel(model: SessionSnapshot["model"]): Promise<void> { this.value = { ...this.value, model }; }
  async setThinking(thinkingLevel: SessionSnapshot["thinkingLevel"]): Promise<void> { this.value = { ...this.value, thinkingLevel }; }
  subscribe(listener: (event: SessionRuntimeEvent) => void): () => void { this.listeners.add(listener); return () => this.listeners.delete(listener); }
  async dispose(): Promise<void> {}
}
class Backend implements SessionBackend {
  private readonly runtimes = new Map<string, Runtime>();
  private readonly sessions: SessionSummary[] = [];
  async listSessions(): Promise<SessionSummary[]> { return structuredClone(this.sessions); }
  async listModels(): Promise<ModelMetadata[]> { return []; }
  async createSession(options: CreateSessionOptions & { id: string }): Promise<SessionRuntime> { const runtime = new Runtime(options.id); this.runtimes.set(options.id, runtime); this.sessions.push({ ...runtime.snapshot() }); return runtime; }
  async openSession(id: string): Promise<SessionRuntime> { const runtime = this.runtimes.get(id); if (!runtime) throw new Error(`missing session ${id}`); return runtime; }
}

const backend = new Backend();
const server = new PiServer(backend, { serverId: "g4-server" });
const client = new PiClient({ transportFactory: connectionTransportFactory((connection) => server.accept(connection)) });
try {
  const connected = await client.connect();
  assert(connected.serverId === "g4-server" && client.connected, "client/server 握手完成");
  const events: string[] = [];
  client.onEvent((event) => events.push(event.type));
  const session = await client.createSession({ cwd: "/tmp/g4" });
  const result = await session.prompt("G4 remote prompt");
  assert(result.transcript.some((item) => JSON.stringify(item).includes("G4 remote prompt")), "远程 prompt 结果回到 session handle");
  assert(events.includes("server_snapshot"), "客户端收到权威 server_snapshot");
  assert(events.includes("session_progress"), "客户端收到瞬时 progress event");
  await session.dispose();
  console.log("G4 acceptance passed");
} finally {
  await client.dispose();
  await server.close();
}
