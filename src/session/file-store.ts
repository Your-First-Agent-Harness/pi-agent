/**
 * D55：会话文件存储接缝。
 *
 * 与 ExecutionEnv 同款思路：repository 只认识 SessionFileStore 接口，
 * Node 实现放在本文件，测试用内存假对象，解析逻辑可以零文件依赖单测。
 */

import { appendFile, readFile, writeFile } from "node:fs/promises";

export interface SessionFileStore {
  /** 文件不存在返回 null（首次创建场景）；其余 I/O 错误直接抛。 */
  read(): Promise<string | null>;
  /** 首次写 header 用；调用方保证只在新建时调用一次。 */
  write(content: string): Promise<void>;
  /** 追加一行（含换行）；append-only 语义。 */
  append(line: string): Promise<void>;
}

export class NodeSessionFileStore implements SessionFileStore {
  constructor(private readonly path: string) {}

  async read(): Promise<string | null> {
    try {
      return await readFile(this.path, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return null;
      }
      throw error;
    }
  }

  async write(content: string): Promise<void> {
    await writeFile(this.path, content, "utf8");
  }

  async append(line: string): Promise<void> {
    await appendFile(this.path, line, "utf8");
  }
}
