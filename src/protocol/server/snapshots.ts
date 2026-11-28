/**
 * D86：服务端 snapshot 发布器——权威状态的唯一出口。
 *
 * PI 源码对照：packages/server/src/snapshots.ts。
 * 核心教学点：session_progress 这类事件只是临时提示，客户端不能拿它当状态；
 * 只有带单调递增 revision 的 server_snapshot 才是权威状态。
 * 广播串行化（promise 队列）保证 revision 顺序与连接间发送顺序一致。
 */

import {
  PROTOCOL_VERSION,
  type EventEnvelope,
  type ModelMetadata,
  type ServerSnapshot,
  type SessionSummary,
} from "../schemas.ts";
import type { ConnectionState } from "./connection.ts";
import type { SessionBackend } from "./types.ts";

interface SnapshotPublisherOptions {
  serverId: string;
  backend: SessionBackend;
  connections: Set<ConnectionState>;
  isClosing: () => boolean;
  listSessions: (connection?: ConnectionState) => Promise<SessionSummary[]>;
  sendMessage: (connection: ConnectionState, message: EventEnvelope) => Promise<boolean>;
  reportError: (error: unknown) => void;
}

export class ServerSnapshotPublisher {
  private readonly options: SnapshotPublisherOptions;
  private revision = 0;
  private broadcastQueue: Promise<void> = Promise.resolve();

  constructor(options: SnapshotPublisherOptions) {
    this.options = options;
  }

  get currentRevision(): number {
    return this.revision;
  }

  async get(models?: ModelMetadata[], connection?: ConnectionState): Promise<ServerSnapshot> {
    return {
      serverId: this.options.serverId,
      protocolVersion: PROTOCOL_VERSION,
      revision: this.revision,
      sessions: await this.options.listSessions(connection),
      models: models ?? (await this.options.backend.listModels()),
    };
  }

  /** 排队一次广播；多次触发合并到串行队列，revision 永不乱序。 */
  broadcast(): Promise<void> {
    const broadcast = this.broadcastQueue.then(() => this.performBroadcast());
    this.broadcastQueue = broadcast.catch((error: unknown) => this.options.reportError(error));
    return broadcast;
  }

  private async performBroadcast(): Promise<void> {
    const readyConnections = [...this.options.connections].filter(
      (connection) => connection.stage === "ready" && !connection.disconnected,
    );
    if (readyConnections.length === 0 || this.options.isClosing()) {
      return;
    }
    const revision = ++this.revision;
    const models = await this.options.backend.listModels();
    for (const connection of readyConnections) {
      const snapshot = await this.get(models, connection);
      const envelope: EventEnvelope = {
        type: "event",
        event: { type: "server_snapshot", snapshot: { ...snapshot, revision } },
      };
      await this.options.sendMessage(connection, envelope);
    }
  }
}
