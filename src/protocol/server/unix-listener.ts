/**
 * D86：unix domain socket 监听器（文件系统权限模型）。
 *
 * PI 源码对照：packages/server/src/transports/unix/listener.ts（教学裁剪：
 * 去掉私有 bind 路径 + 硬链接双路径，保留 stale socket 探测、0600 权限、
 * 优雅关闭与 Socket → ByteConnection 适配）。
 *
 * 安全要点：
 * - 套接字就是文件系统上的一个节点，权限位即访问控制：默认 0600，
 *   只有属主可连接；目录 0700。
 * - 路径上已存在普通文件/目录时拒绝删除（只清理自己产生的 stale socket），
 *   避免 unlink 误伤用户数据。
 */

import { lstat, mkdir, chmod, unlink } from "node:fs/promises";
import { createConnection, createServer, type Server, type Socket } from "node:net";
import { dirname } from "node:path";
import type {
  ByteConnection,
  ByteConnectionAcceptor,
  ByteConnectionHandler,
} from "./connection.ts";
import type { PiServerListener } from "./listener.ts";

const DEFAULT_SOCKET_MODE = 0o600;
const MAX_UNIX_SOCKET_PATH_BYTES = process.platform === "linux" ? 107 : 103;

export interface UnixListenerOptions {
  path: string;
  mode?: number;
  onError?: (error: Error) => void;
}

export function validateUnixSocketPath(path: string): void {
  if (path === "") {
    throw new TypeError("Unix socket path must not be empty");
  }
  if (Buffer.byteLength(path, "utf8") > MAX_UNIX_SOCKET_PATH_BYTES) {
    throw new TypeError(
      `Unix socket path is too long; maximum is ${MAX_UNIX_SOCKET_PATH_BYTES} UTF-8 bytes`,
    );
  }
}

/** 只清理 stale socket；遇到非套接字节点直接报错，绝不 unlink 用户文件。 */
async function removeStaleSocket(path: string): Promise<void> {
  let stats;
  try {
    stats = await lstat(path);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return;
    }
    throw error;
  }
  if (!stats.isSocket()) {
    throw new Error(`Refusing to remove non-socket file at Unix socket path: ${path}`);
  }
  await unlink(path);
}

class UnixByteConnection implements ByteConnection {
  closed = false;

  constructor(private readonly socket: Socket) {}

  /** 构造与接线分离：先让 accept() 拿到连接对象，再用返回的 handler 绑定事件。 */
  wire(handler: ByteConnectionHandler, reportError: (error: Error) => void): void {
    this.socket.on("data", (chunk: Buffer) => {
      // Buffer 来自共享内存池，复制成独立 Uint8Array 再交给协议层。
      handler.onData(Uint8Array.from(chunk));
    });
    this.socket.on("close", () => {
      if (!this.closed) {
        this.closed = true;
        handler.onClose();
      }
    });
    this.socket.on("error", (error) => {
      reportError(error);
      handler.onError(error);
    });
  }

  send(chunk: Uint8Array): Promise<void> {
    if (this.closed) {
      return Promise.reject(new Error("Unix connection is closed"));
    }
    return new Promise((resolve, reject) => {
      this.socket.write(chunk, (error) => {
        if (error) {
          reject(error);
        } else {
          resolve();
        }
      });
    });
  }

  async close(finalChunk?: Uint8Array): Promise<void> {
    if (this.closed) {
      return;
    }
    this.closed = true;
    if (finalChunk && finalChunk.byteLength > 0) {
      await new Promise<void>((resolve) => {
        this.socket.end(finalChunk, () => resolve());
      });
    } else {
      this.socket.end();
    }
    this.socket.destroy();
  }
}

export class UnixSocketListener implements PiServerListener {
  private readonly path: string;
  private readonly mode: number;
  private readonly reportError: (error: Error) => void;
  private server: Server | undefined;
  private readonly connections = new Set<UnixByteConnection>();
  private boundPath: string | undefined;

  constructor(options: UnixListenerOptions) {
    validateUnixSocketPath(options.path);
    this.path = options.path;
    this.mode = options.mode ?? DEFAULT_SOCKET_MODE;
    this.reportError = (error) => {
      try {
        options.onError?.(error);
      } catch {
        // 错误观察者不能影响监听器。
      }
    };
  }

  get address(): string | undefined {
    return this.boundPath;
  }

  async start(accept: ByteConnectionAcceptor): Promise<void> {
    if (this.server) {
      throw new Error("Unix listener is already started");
    }
    await mkdir(dirname(this.path), { recursive: true, mode: 0o700 });
    await removeStaleSocket(this.path);

    const server = createServer((socket) => this.acceptSocket(socket, accept));
    server.on("error", (error) => this.reportError(error));
    this.server = server;
    try {
      await new Promise<void>((resolve, reject) => {
        server.once("listening", () => resolve());
        server.once("error", (error) => reject(error));
        server.listen(this.path);
      });
      await chmod(this.path, this.mode);
      const stats = await lstat(this.path);
      if (!stats.isSocket()) {
        throw new Error(`Unix listener path is not a socket after binding: ${this.path}`);
      }
      this.boundPath = this.path;
    } catch (error) {
      await this.closeServerAndCleanup(server);
      this.server = undefined;
      throw error;
    }
  }

  async close(): Promise<void> {
    const server = this.server;
    if (!server) {
      return;
    }
    this.server = undefined;
    for (const connection of this.connections) {
      await connection.close();
    }
    this.connections.clear();
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
    if (this.boundPath) {
      await unlink(this.boundPath).catch(() => {});
      this.boundPath = undefined;
    }
  }

  /** 测试辅助：以客户端身份连到本监听器。 */
  connect(): Socket {
    if (!this.boundPath) {
      throw new Error("Unix listener is not started");
    }
    return createConnection(this.boundPath);
  }

  private acceptSocket(socket: Socket, accept: ByteConnectionAcceptor): void {
    const connection = new UnixByteConnection(socket);
    const handler = accept(connection);
    connection.wire(handler, this.reportError);
    this.connections.add(connection);
    socket.once("close", () => {
      this.connections.delete(connection);
    });
  }

  private async closeServerAndCleanup(server: Server): Promise<void> {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
    await unlink(this.path).catch(() => {});
  }
}
