/**
 * D86：在线会话管理器——连接、命令与运行时事件的交汇点。
 *
 * PI 源码对照：packages/server/src/sessions.ts（教学版裁剪：去掉 opening
 * 去重链与硬链接级处置，保留 attach/detach、命令分派、snapshot 归一化、
 * 运行时事件广播与空闲回收）。
 *
 * 状态纪律：任何状态变化后都以 runtime.snapshot() 重新生成权威快照，
 * progress 事件只做临时提示；会话在无连接、无操作且 idle 时回收。
 */

import { randomUUID } from "node:crypto";
import {
  type Command,
  type CommandResult,
  type EventEnvelope,
  type SessionSnapshot,
  type SessionSummary,
} from "../schemas.ts";
import type { ByteConnection, ConnectionState } from "./connection.ts";
import { PiServerError, SessionNotFoundError } from "./errors.ts";
import type {
  CreateSessionOptions,
  SessionBackend,
  SessionRuntime,
  SessionRuntimeEvent,
} from "./types.ts";

interface LiveSession {
  id: string;
  runtime: SessionRuntime;
  connections: Set<ConnectionState>;
  unsubscribe: () => void;
  operationCount: number;
  ready: boolean;
  terminal: boolean;
  disposing?: Promise<void>;
}

interface LiveSessionManagerOptions {
  backend: SessionBackend;
  isClosing: () => boolean;
  sendMessage: (connection: ConnectionState, message: EventEnvelope) => Promise<boolean>;
  closeConnection: (connection: ByteConnection) => Promise<void>;
  disconnect: (connection: ConnectionState) => Promise<void>;
  broadcastServerSnapshot: () => void;
  reportError: (error: unknown) => void;
}

function toSummary(snapshot: SessionSnapshot): SessionSummary {
  return {
    id: snapshot.id,
    ...(snapshot.name === undefined ? {} : { name: snapshot.name }),
    cwd: snapshot.cwd,
    createdAt: snapshot.createdAt,
    updatedAt: snapshot.updatedAt,
    phase: snapshot.phase,
    model: snapshot.model,
    thinkingLevel: snapshot.thinkingLevel,
    attached: snapshot.attached,
    locked: snapshot.locked,
  };
}

export class LiveSessionManager {
  private readonly options: LiveSessionManagerOptions;
  private readonly liveSessions = new Map<string, LiveSession>();

  constructor(options: LiveSessionManagerOptions) {
    this.options = options;
  }

  async executeCommand(connection: ConnectionState, command: Command): Promise<CommandResult> {
    switch (command.command) {
      case "list":
        return { command: "list", sessions: await this.listSummaries(connection) };
      case "create": {
        const id = randomUUID();
        const createOptions: CreateSessionOptions = {
          id,
          cwd: command.cwd,
          name: command.name,
          model: command.model,
          thinkingLevel: command.thinkingLevel,
        };
        const live = await this.acquire(id, () => this.options.backend.createSession(createOptions));
        await this.attach(connection, live);
        const session = this.forConnection(await this.broadcastSnapshot(live), connection);
        this.options.broadcastServerSnapshot();
        return { command: "create", session };
      }
      case "attach": {
        const live = await this.acquire(command.sessionId, () =>
          this.options.backend.openSession(command.sessionId),
        );
        await this.attach(connection, live);
        const session = this.forConnection(await this.broadcastSnapshot(live), connection);
        this.options.broadcastServerSnapshot();
        return { command: "attach", session };
      }
      case "detach": {
        const live = this.liveSessions.get(command.sessionId);
        if (connection.sessionIds.has(command.sessionId)) {
          connection.sessionIds.delete(command.sessionId);
          if (live) {
            live.connections.delete(connection);
            if (live.connections.size > 0 && !live.terminal && !live.disposing) {
              await this.broadcastSnapshot(live);
            }
            await this.maybeDispose(live);
          }
          this.options.broadcastServerSnapshot();
        }
        return { command: "detach", sessionId: command.sessionId };
      }
      case "prompt": {
        const live = this.requireAttached(connection, command.sessionId);
        const session = await this.runOperation(live, () =>
          live.runtime.prompt({ text: command.text }),
        );
        return { command: "prompt", session: this.forConnection(session, connection) };
      }
      case "steer": {
        const live = this.requireAttached(connection, command.sessionId);
        const session = await this.runOperation(live, () =>
          live.runtime.steer({ text: command.text }),
        );
        return { command: "steer", session: this.forConnection(session, connection) };
      }
      case "abort": {
        const live = this.requireAttached(connection, command.sessionId);
        const session = await this.runOperation(live, () => live.runtime.abort());
        return { command: "abort", session: this.forConnection(session, connection) };
      }
      case "set_model": {
        const live = this.requireAttached(connection, command.sessionId);
        const session = await this.runOperation(live, () =>
          live.runtime.setModel(command.model),
        );
        return { command: "set_model", session: this.forConnection(session, connection) };
      }
      case "set_thinking": {
        const live = this.requireAttached(connection, command.sessionId);
        const session = await this.runOperation(live, () =>
          live.runtime.setThinking(command.thinkingLevel),
        );
        return { command: "set_thinking", session: this.forConnection(session, connection) };
      }
    }
  }

  async disconnect(connection: ConnectionState): Promise<void> {
    const sessions = [...connection.sessionIds]
      .map((id) => this.liveSessions.get(id))
      .filter((live): live is LiveSession => live !== undefined);
    connection.sessionIds.clear();
    for (const live of sessions) {
      live.connections.delete(connection);
    }
    const results = await Promise.allSettled(sessions.map((live) => this.maybeDispose(live)));
    for (const result of results) {
      if (result.status === "rejected") {
        this.options.reportError(result.reason);
      }
    }
  }

  async listSummaries(connection?: ConnectionState): Promise<SessionSummary[]> {
    const stored = await this.options.backend.listSessions();
    const liveById = new Map<string, SessionSnapshot>();
    for (const live of this.liveSessions.values()) {
      if (!live.disposing) {
        liveById.set(live.id, await this.normalizedSnapshot(live));
      }
    }
    const summaries = stored.map((summary) => {
      const snapshot = liveById.get(summary.id);
      if (!snapshot) {
        return { ...summary, attached: false };
      }
      liveById.delete(summary.id);
      return { ...toSummary(snapshot), attached: connection?.sessionIds.has(snapshot.id) ?? false };
    });
    for (const snapshot of liveById.values()) {
      summaries.push({
        ...toSummary(snapshot),
        attached: connection?.sessionIds.has(snapshot.id) ?? false,
      });
    }
    return summaries;
  }

  async close(): Promise<void> {
    const sessions = [...this.liveSessions.values()];
    this.liveSessions.clear();
    await Promise.all(
      sessions.map(async (live) => {
        if (live.disposing) {
          await live.disposing;
          return;
        }
        live.unsubscribe();
        await live.runtime.dispose();
      }),
    );
  }

  private async runOperation(
    live: LiveSession,
    operation: () => Promise<void>,
  ): Promise<SessionSnapshot> {
    live.operationCount += 1;
    try {
      await operation();
      return this.broadcastSnapshot(live);
    } finally {
      live.operationCount -= 1;
      void this.maybeDispose(live).catch((error: unknown) => this.options.reportError(error));
    }
  }

  private async acquire(
    id: string,
    acquireRuntime: () => Promise<SessionRuntime>,
  ): Promise<LiveSession> {
    const existing = this.liveSessions.get(id);
    if (existing) {
      if (existing.terminal) {
        throw new PiServerError("session_locked", `Session runtime is terminating: ${id}`);
      }
      if (existing.disposing) {
        await existing.disposing;
      }
      const current = this.liveSessions.get(id);
      if (current) {
        return current;
      }
    }
    return this.create(id, acquireRuntime);
  }

  private async create(id: string, acquireRuntime: () => Promise<SessionRuntime>): Promise<LiveSession> {
    const runtime = await acquireRuntime();
    if (this.options.isClosing()) {
      await runtime.dispose();
      throw new Error("PiServer closed while acquiring a session runtime");
    }
    let live: LiveSession | undefined;
    try {
      const snapshot = await runtime.snapshot();
      if (snapshot.id !== id) {
        throw new PiServerError(
          "invalid_request",
          `Backend returned session ${snapshot.id} for server-assigned session ${id}`,
        );
      }
      live = {
        id,
        runtime,
        connections: new Set(),
        unsubscribe: () => {},
        operationCount: 0,
        ready: false,
        terminal: false,
      };
      live.unsubscribe = runtime.subscribe((event) => this.handleRuntimeEvent(live!, event));
      this.liveSessions.set(id, live);
      live.ready = true;
      return live;
    } catch (error) {
      if (live) {
        live.unsubscribe();
      }
      try {
        await runtime.dispose();
      } catch (disposeError) {
        this.options.reportError(disposeError);
      }
      throw error;
    }
  }

  private handleRuntimeEvent(live: LiveSession, event: SessionRuntimeEvent): void {
    if (event.type === "error") {
      void this.terminate(live, event.error).catch((error: unknown) =>
        this.options.reportError(error),
      );
      return;
    }
    if (event.type === "progress") {
      const envelope: EventEnvelope = {
        type: "event",
        event: { type: "session_progress", sessionId: live.id, progress: event.progress },
      };
      for (const connection of live.connections) {
        void this.options.sendMessage(connection, envelope);
      }
      return;
    }
    void this.broadcastSnapshot(live).catch((error: unknown) => this.options.reportError(error));
  }

  private async terminate(live: LiveSession, error: PiServerError): Promise<void> {
    if (live.terminal) {
      return;
    }
    live.terminal = true;
    this.options.reportError(error);
    live.unsubscribe();
    const connections = [...live.connections];
    await Promise.all(
      connections.map((connection) => this.options.closeConnection(connection.connection)),
    );
    await Promise.all(connections.map((connection) => this.options.disconnect(connection)));
    await this.maybeDispose(live);
  }

  private async normalizedSnapshot(live: LiveSession): Promise<SessionSnapshot> {
    const snapshot = await live.runtime.snapshot();
    if (snapshot.id !== live.id) {
      throw new PiServerError(
        "invalid_request",
        `Runtime session ID changed from ${live.id} to ${snapshot.id}`,
      );
    }
    return {
      ...snapshot,
      phase: live.runtime.getPhase(),
      attached: live.connections.size > 0,
      locked: true,
    };
  }

  private forConnection(
    snapshot: SessionSnapshot,
    connection: ConnectionState,
  ): SessionSnapshot {
    return { ...snapshot, attached: connection.sessionIds.has(snapshot.id) };
  }

  private async broadcastSnapshot(live: LiveSession): Promise<SessionSnapshot> {
    const snapshot = await this.normalizedSnapshot(live);
    const envelope: EventEnvelope = {
      type: "event",
      event: { type: "session_snapshot", snapshot },
    };
    for (const connection of live.connections) {
      void this.options.sendMessage(connection, envelope);
    }
    return snapshot;
  }

  private async attach(connection: ConnectionState, live: LiveSession): Promise<void> {
    if (connection.disconnected || connection.stage !== "ready" || connection.connection.closed) {
      await this.maybeDispose(live);
      throw new PiServerError("invalid_request", "Connection closed while attaching to a session");
    }
    connection.sessionIds.add(live.id);
    live.connections.add(connection);
  }

  private requireAttached(connection: ConnectionState, sessionId: string): LiveSession {
    if (!connection.sessionIds.has(sessionId)) {
      throw new PiServerError(
        "invalid_request",
        `Connection is not attached to session ${sessionId}`,
      );
    }
    const live = this.liveSessions.get(sessionId);
    if (!live || live.terminal || live.disposing) {
      throw new SessionNotFoundError(`Session is not live: ${sessionId}`);
    }
    return live;
  }

  private async maybeDispose(live: LiveSession): Promise<void> {
    if (
      this.options.isClosing() ||
      !live.ready ||
      live.disposing ||
      live.connections.size > 0 ||
      live.operationCount > 0 ||
      (!live.terminal && live.runtime.getPhase() !== "idle")
    ) {
      return live.disposing;
    }
    live.unsubscribe();
    live.disposing = (async () => {
      try {
        await live.runtime.dispose();
      } finally {
        if (this.liveSessions.get(live.id) === live) {
          this.liveSessions.delete(live.id);
        }
      }
    })();
    await live.disposing;
    if (!this.options.isClosing()) {
      this.options.broadcastServerSnapshot();
    }
  }
}
