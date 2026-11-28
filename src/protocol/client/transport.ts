import type { ByteConnection, ByteConnectionHandler } from "../server/connection.ts";

export interface ByteTransport {
  send(chunk: Uint8Array): Promise<void>;
  close(): void;
}

export interface ByteTransportHandlers {
  onData(chunk: Uint8Array): void;
  onClose(): void;
  onError(error: Error): void;
}

export type ByteTransportFactory = (
  handlers: ByteTransportHandlers,
) => ByteTransport | Promise<ByteTransport>;

/** 将 PiServer.accept 接到内存管道，供离线验收和单元测试使用。 */
export function connectionTransportFactory(
  accept: (connection: ByteConnection) => ByteConnectionHandler,
): ByteTransportFactory {
  return (handlers) => {
    const client = new LoopbackTransport(handlers);
    const server = new LoopbackConnection((chunk) => client.deliver(chunk), () => client.close());
    const serverHandler = accept(server);
    server.attach(serverHandler);
    client.peer = server;
    return client;
  };
}

class LoopbackTransport implements ByteTransport {
  peer: LoopbackConnection | undefined;
  closed = false;

  constructor(private readonly handlers: ByteTransportHandlers) {}

  async send(chunk: Uint8Array): Promise<void> {
    if (this.closed || !this.peer || this.peer.closed) throw new Error("transport is closed");
    const peer = this.peer;
    const copy = chunk.slice();
    queueMicrotask(() => peer.deliver(copy));
  }

  deliver(chunk: Uint8Array): void {
    this.handlers.onData(chunk);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    const peer = this.peer;
    queueMicrotask(() => {
      if (peer && !peer.closed) {
        peer.closed = true;
        peer.notifyClose();
      }
      this.handlers.onClose();
    });
  }
}

class LoopbackConnection implements ByteConnection {
  closed = false;
  private handler: ByteConnectionHandler | undefined;

  constructor(
    private readonly deliverToClient: (chunk: Uint8Array) => void,
    private readonly closeClient: () => void,
  ) {}

  attach(handler: ByteConnectionHandler): void {
    this.handler = handler;
  }

  deliver(chunk: Uint8Array): void {
    this.handler?.onData(chunk);
  }

  notifyClose(): void {
    this.handler?.onClose();
  }

  async send(chunk: Uint8Array): Promise<void> {
    if (this.closed) throw new Error("connection is closed");
    const copy = chunk.slice();
    queueMicrotask(() => this.deliverToClient(copy));
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.closeClient();
  }
}
