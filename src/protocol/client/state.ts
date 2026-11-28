import type { CommandResult, ServerEvent, ServerSnapshot, SessionSnapshot } from "../schemas.ts";
import { toError } from "./errors.ts";
import type { ListenerErrorHandler, Unsubscribe } from "./types.ts";

export class ClientState {
  private readonly sessionSnapshots = new Map<string, SessionSnapshot>();
  private readonly attachedSessionIds = new Set<string>();
  private readonly snapshotListeners = new Set<(snapshot: ServerSnapshot) => void>();
  private readonly eventListeners = new Set<(event: ServerEvent) => void>();
  private readonly sessionSnapshotListeners = new Map<string, Set<(snapshot: SessionSnapshot) => void>>();
  private readonly sessionEventListeners = new Map<string, Set<(event: ServerEvent) => void>>();
  private readonly onListenerError: ListenerErrorHandler | undefined;
  private currentSnapshot: ServerSnapshot | undefined;

  constructor(onListenerError?: ListenerErrorHandler) {
    this.onListenerError = onListenerError;
  }

  get snapshot(): ServerSnapshot | undefined { return this.currentSnapshot; }

  reset(): void {
    this.currentSnapshot = undefined;
    this.sessionSnapshots.clear();
    this.attachedSessionIds.clear();
  }

  clearAttachments(): void { this.attachedSessionIds.clear(); }
  dispose(): void {
    this.reset();
    this.snapshotListeners.clear();
    this.eventListeners.clear();
    this.sessionSnapshotListeners.clear();
    this.sessionEventListeners.clear();
  }
  getSessionSnapshot(id: string): SessionSnapshot | undefined { return this.sessionSnapshots.get(id); }
  isSessionAttached(id: string): boolean { return this.attachedSessionIds.has(id); }
  forgetSessionSnapshot(id: string): SessionSnapshot | undefined {
    const snapshot = this.sessionSnapshots.get(id);
    this.sessionSnapshots.delete(id);
    return snapshot;
  }
  restoreSessionSnapshot(snapshot: SessionSnapshot): void {
    if (!this.sessionSnapshots.has(snapshot.id)) this.sessionSnapshots.set(snapshot.id, snapshot);
  }
  subscribe(listener: (snapshot: ServerSnapshot) => void): Unsubscribe {
    this.snapshotListeners.add(listener); return () => this.snapshotListeners.delete(listener);
  }
  onEvent(listener: (event: ServerEvent) => void): Unsubscribe {
    this.eventListeners.add(listener); return () => this.eventListeners.delete(listener);
  }
  subscribeSession(id: string, listener: (snapshot: SessionSnapshot) => void): Unsubscribe {
    return addMappedListener(this.sessionSnapshotListeners, id, listener);
  }
  onSessionEvent(id: string, listener: (event: ServerEvent) => void): Unsubscribe {
    return addMappedListener(this.sessionEventListeners, id, listener);
  }

  applyResult(result: CommandResult): void {
    if (result.command === "list") return;
    if (result.command === "detach") {
      this.attachedSessionIds.delete(result.sessionId);
      const snapshot = this.sessionSnapshots.get(result.sessionId);
      if (snapshot) this.applySessionSnapshot({ ...snapshot, attached: false }, true);
      return;
    }
    this.applySessionSnapshot(result.session);
  }

  applyEvent(event: ServerEvent): void {
    if (event.type === "server_snapshot") this.applyServerSnapshot(event.snapshot);
    if (event.type === "session_snapshot") this.applySessionSnapshot(event.snapshot);
    if (event.type === "session_removed") {
      this.sessionSnapshots.delete(event.sessionId);
      this.attachedSessionIds.delete(event.sessionId);
    }
    this.notify(this.eventListeners, event);
    const id = event.type === "session_snapshot" ? event.snapshot.id :
      event.type === "session_progress" || event.type === "session_removed" ? event.sessionId : undefined;
    if (id) this.notify(this.sessionEventListeners.get(id), event);
  }

  applyServerSnapshot(snapshot: ServerSnapshot): void {
    if (this.currentSnapshot && snapshot.revision < this.currentSnapshot.revision) return;
    this.currentSnapshot = snapshot;
    this.attachedSessionIds.clear();
    for (const session of snapshot.sessions) {
      if (session.attached) this.attachedSessionIds.add(session.id);
    }
    this.notify(this.snapshotListeners, snapshot);
  }

  private applySessionSnapshot(snapshot: SessionSnapshot, force = false): void {
    const current = this.sessionSnapshots.get(snapshot.id);
    if (!force && current && snapshot.revision < current.revision) return;
    this.sessionSnapshots.set(snapshot.id, snapshot);
    if (snapshot.attached) this.attachedSessionIds.add(snapshot.id);
    else this.attachedSessionIds.delete(snapshot.id);
    this.notify(this.sessionSnapshotListeners.get(snapshot.id), snapshot);
  }

  private notify<T>(listeners: Iterable<(value: T) => void> | undefined, value: T): void {
    for (const listener of listeners ?? []) {
      try { listener(value); } catch (error) { this.reportListenerError(error); }
    }
  }
  private reportListenerError(error: unknown): void {
    if (!this.onListenerError) return;
    try { this.onListenerError(toError(error)); } catch { /* diagnostics are isolated */ }
  }
}

function addMappedListener<T>(map: Map<string, Set<(value: T) => void>>, id: string, listener: (value: T) => void): Unsubscribe {
  let listeners = map.get(id);
  if (!listeners) { listeners = new Set(); map.set(id, listeners); }
  listeners.add(listener);
  return () => { listeners?.delete(listener); if (listeners?.size === 0) map.delete(id); };
}
