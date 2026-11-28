/**
 * D28：ExecutionEnv 抽象。
 *
 * PI 源码对照：packages/agent/src/harness/env/nodejs.ts（fs/shell 能力拆分）。
 * 工具只认识这个接口，不直接 import node:fs；同一套工具因此可以在
 * Node、沙箱或测试替身环境运行。所有方法返回 Result，预期失败不 throw。
 */

import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import type { FsError } from "./result.ts";
import { err, fsError, ok, type Result } from "./result.ts";

export interface WriteOptions {
  /** 默认 false：已存在文件拒绝写入（D30 路径保护工具使用）。 */
  overwrite?: boolean;
  /** 自动创建父目录。 */
  ensureParent?: boolean;
}

export interface ExecutionEnv {
  readTextFile(path: string): Promise<Result<string, FsError>>;
  writeTextFile(
    path: string,
    content: string,
    options?: WriteOptions,
  ): Promise<Result<void, FsError>>;
  pathExists(path: string): Promise<boolean>;
}

function mapNodeError(error: unknown, path: string): FsError {
  const code = (error as NodeJS.ErrnoException)?.code;
  switch (code) {
    case "ENOENT":
      return fsError("not_found", "file or directory does not exist", path);
    case "EEXIST":
      return fsError("already_exists", "path already exists", path);
    case "EACCES":
    case "EPERM":
      return fsError("permission_denied", "operation not permitted", path);
    case "EISDIR":
      return fsError("is_directory", "path is a directory", path);
    default:
      return fsError(
        "io_error",
        error instanceof Error ? error.message : String(error),
        path,
      );
  }
}

export class NodeExecutionEnv implements ExecutionEnv {
  async readTextFile(path: string): Promise<Result<string, FsError>> {
    try {
      const content = await readFile(path, "utf8");
      return ok(content);
    } catch (error) {
      return err(mapNodeError(error, path));
    }
  }

  async writeTextFile(
    path: string,
    content: string,
    options: WriteOptions = {},
  ): Promise<Result<void, FsError>> {
    try {
      if (!options.overwrite) {
        const exists = await this.pathExists(path);
        if (exists) {
          return err(fsError("already_exists", "refusing to overwrite", path));
        }
      }
      if (options.ensureParent) {
        const parent = path.replace(/\/[^/]*$/, "") || ".";
        await mkdir(parent, { recursive: true });
      }
      await writeFile(path, content, "utf8");
      return ok(undefined);
    } catch (error) {
      return err(mapNodeError(error, path));
    }
  }

  async pathExists(path: string): Promise<boolean> {
    try {
      await access(path);
      return true;
    } catch {
      return false;
    }
  }
}
