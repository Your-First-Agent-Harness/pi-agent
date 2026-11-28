/**
 * D86：传输监听器接口。
 *
 * PI 源码对照：packages/server/src/listener.ts。
 * PiServer 面向接口编程：unix socket 是其中一种实现，
 * 测试可以挂内存监听器或直接调用 accept()。
 */

import type { ByteConnectionAcceptor } from "./connection.ts";

export interface PiServerListener {
  readonly address: string | undefined;
  start(accept: ByteConnectionAcceptor): Promise<void>;
  close(): Promise<void>;
}
