import { encodeClientMessage, ProtocolValidationError } from "../index.ts";
import type { Command, CommandResult, ResultForCommand, ServerEvent, ServerMessage, ServerSnapshot, SessionSummary } from "../schemas.ts";
import { Connection } from "./connection.ts";
import { PiClientDisposedError, PiDisconnectedError, PiServerError, PiSessionDetachedError, PiSessionOwnershipError, toError } from "./errors.ts";
import { createPromiseResolvers } from "./promise.ts";
import { SessionHandle, type AcquireSessionOptions, type SessionHandleCallbacks, type SessionLeaseMode } from "./session-handle.ts";
import { ClientState } from "./state.ts";
import type { ConnectionState, ConnectionStateChange, CreateSessionOptions, PiClientOptions, Unsubscribe } from "./types.ts";

interface PendingRequest { command: Command; resolve(result: CommandResult): void; reject(error: Error): void; }
interface LeaseToken { mode: SessionLeaseMode; }

export class PiClient {
  private readonly state: ClientState;
  private readonly connection: Connection;
  private readonly pending = new Map<string, PendingRequest>();
  private readonly leaseCounts = new Map<string, number>();
  private readonly exclusive = new Map<string, LeaseToken>();
  private readonly listeners = new Set<(change: ConnectionStateChange) => void>();
  private sequence = 0;
  private disposedState = false;
  private disposePromise: Promise<void> | undefined;

  constructor(private readonly options: PiClientOptions) {
    this.state = new ClientState(options.onListenerError);
    this.connection = new Connection({
      transportFactory: options.transportFactory,
      maxFrameLength: options.maxFrameLength,
      onHandshake: (snapshot) => this.state.applyServerSnapshot(snapshot),
      onMessage: (message) => this.handleMessage(message),
      onStateChange: (change) => this.handleConnectionStateChange(change),
    });
  }
  static async connect(options: PiClientOptions): Promise<PiClient> { const client = new PiClient(options); try { await client.connect(); return client; } catch (error) { await client.dispose(); throw error; } }
  get disposed(): boolean { return this.disposedState; }
  get connectionState(): ConnectionState { return this.connection.state; }
  get connected(): boolean { return this.connection.state === "connected"; }
  get snapshot(): ServerSnapshot | undefined { return this.state.snapshot; }
  connect(): Promise<ServerSnapshot> { this.assertNotDisposed(); if (this.connectionState === "disconnected") this.state.reset(); return this.connection.connect(); }
  reconnect(): Promise<ServerSnapshot> { return this.connect(); }
  disconnect(reason = "Client disconnected"): void { this.connection.disconnect(reason); }
  subscribe(listener: (snapshot: ServerSnapshot) => void): Unsubscribe { this.assertNotDisposed(); return this.state.subscribe(listener); }
  onEvent(listener: (event: ServerEvent) => void): Unsubscribe { this.assertNotDisposed(); return this.state.onEvent(listener); }
  onConnectionStateChange(listener: (change: ConnectionStateChange) => void): Unsubscribe { this.assertNotDisposed(); this.listeners.add(listener); return () => this.listeners.delete(listener); }
  async listSessions(): Promise<readonly SessionSummary[]> { return (await this.request({ command: "list" })).sessions; }
  async createSession(options: CreateSessionOptions = {}): Promise<SessionHandle> { const command: Extract<Command, { command: "create" }> = { command: "create", ...options }; const result = await this.request(command); const sessionId = result.session.id; const token = this.reserve(sessionId, "exclusive"); return this.createLease(sessionId, token); }
  async attachSession(sessionId: string): Promise<SessionHandle> { return this.acquireSession(sessionId, { mode: "shared" }); }
  async acquireSession(sessionId: string, options: AcquireSessionOptions): Promise<SessionHandle> {
    this.assertNotDisposed();
    const token = this.reserve(sessionId, options.mode);
    try {
      if (!this.state.isSessionAttached(sessionId)) await this.request({ command: "attach", sessionId });
      return this.createLease(sessionId, token);
    } catch (error) { this.release(sessionId, token); throw error; }
  }
  private request<const T extends Command>(command: T): Promise<ResultForCommand<T>> {
    if (this.disposedState) return Promise.reject(new PiClientDisposedError());
    if (!this.connected) return Promise.reject(new PiDisconnectedError());
    const id = `request-${++this.sequence}`;
    const resolvers = createPromiseResolvers<CommandResult>();
    this.pending.set(id, { command, resolve: (result) => resolvers.resolve(result), reject: (error) => resolvers.reject(error) });
    try { const frame = encodeClientMessage({ type: "request", id, request: command }, { maxFrameLength: this.connection.maxFrameLength }); this.connection.send(frame); }
    catch (error) { this.pending.delete(id); resolvers.reject(toError(error)); }
    return resolvers.promise as Promise<ResultForCommand<T>>;
  }
  private createLease(sessionId: string, token: LeaseToken): SessionHandle {
    let active = true;
    const assertActive = (): void => { this.assertNotDisposed(); if (!this.connected) throw new PiDisconnectedError(); if (!active || !this.state.isSessionAttached(sessionId)) throw new PiSessionDetachedError(sessionId); };
    const release = async (): Promise<void> => { if (!active) return; assertActive(); active = false; try { this.release(sessionId, token); if ((this.leaseCounts.get(sessionId) ?? 0) === 0) await this.request({ command: "detach", sessionId }); } catch (error) { active = true; throw error; } };
    const callbacks: SessionHandleCallbacks = {
      isAttached: () => active && this.state.isSessionAttached(sessionId),
      getSnapshot: () => active ? this.state.getSessionSnapshot(sessionId) : undefined,
      subscribe: (listener) => { assertActive(); return this.state.subscribeSession(sessionId, listener); },
      onEvent: (listener) => { assertActive(); return this.state.onSessionEvent(sessionId, listener); },
      detach: release,
      dispose: release,
      request: (command) => { assertActive(); return this.request(command); },
    };
    return new SessionHandle(sessionId, callbacks);
  }
  private handleMessage(message: Exclude<ServerMessage, { type: "hello" | "hello_error" }>): void {
    if (message.type === "event") { this.state.applyEvent(message.event); return; }
    const pending = this.pending.get(message.id); if (!pending) { this.connection.fail(new ProtocolValidationError("Response has no matching request")); return; }
    this.pending.delete(message.id);
    if (!message.ok) { pending.reject(new PiServerError(message.error)); return; }
    if (message.result.command !== pending.command.command) { const error = new ProtocolValidationError("Response command does not match request"); pending.reject(error); this.connection.fail(error); return; }
    this.state.applyResult(message.result); pending.resolve(message.result);
  }
  private handleConnectionStateChange(change: ConnectionStateChange): void {
    if (change.state === "disconnected") { this.state.clearAttachments(); for (const request of this.pending.values()) request.reject(change.error ?? new PiDisconnectedError()); this.pending.clear(); }
    for (const listener of this.listeners) { try { listener(change); } catch (error) { this.options.onListenerError?.(toError(error)); } }
  }
  private reserve(id: string, mode: SessionLeaseMode): LeaseToken {
    const count = this.leaseCounts.get(id) ?? 0;
    if (mode === "exclusive" && count > 0) throw new PiSessionOwnershipError(id, `Session ${id} already has an active lease`);
    if (mode === "shared" && this.exclusive.has(id)) throw new PiSessionOwnershipError(id, `Session ${id} has an exclusive lease`);
    const token = { mode }; this.leaseCounts.set(id, count + 1); if (mode === "exclusive") this.exclusive.set(id, token); return token;
  }
  private release(id: string, token: LeaseToken): void { const count = this.leaseCounts.get(id) ?? 0; if (count <= 1) this.leaseCounts.delete(id); else this.leaseCounts.set(id, count - 1); if (this.exclusive.get(id) === token) this.exclusive.delete(id); }
  async dispose(): Promise<void> { if (this.disposePromise) return this.disposePromise; this.disposedState = true; const error = new PiClientDisposedError(); for (const request of this.pending.values()) request.reject(error); this.pending.clear(); this.connection.disconnect(error); this.state.dispose(); this.listeners.clear(); this.disposePromise = Promise.resolve(); return this.disposePromise; }
  [Symbol.asyncDispose](): Promise<void> { return this.dispose(); }
  private assertNotDisposed(): void { if (this.disposedState) throw new PiClientDisposedError(); }
}
