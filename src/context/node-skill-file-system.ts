/**
 * D71：SkillFileSystem 的 Node 适配器。
 *
 * 纯加载逻辑在 skills.ts，本文件是唯一接触 node:fs 的地方，
 * 与 NodeExecutionEnv/NodeShellEnv 同一适配器分层。
 */

import { readdir, readFile, stat } from "node:fs/promises";
import { err, fsError, ok, type FsError, type Result } from "../tools/result.ts";
import type { SkillFileSystem } from "./skills.ts";

export class NodeSkillFileSystem implements SkillFileSystem {
  async listDirectory(path: string): Promise<Result<string[], FsError>> {
    try {
      return ok(await readdir(path));
    } catch (error) {
      return err(mapError(error, path));
    }
  }

  async readTextFile(path: string): Promise<Result<string, FsError>> {
    try {
      return ok(await readFile(path, "utf8"));
    } catch (error) {
      return err(mapError(error, path));
    }
  }

  async isDirectory(path: string): Promise<boolean> {
    try {
      return (await stat(path)).isDirectory();
    } catch {
      return false;
    }
  }

  async pathExists(path: string): Promise<boolean> {
    try {
      await stat(path);
      return true;
    } catch {
      return false;
    }
  }
}

function mapError(error: unknown, path: string): FsError {
  const code = (error as NodeJS.ErrnoException)?.code;
  if (code === "ENOENT") {
    return fsError("not_found", "file or directory does not exist", path);
  }
  if (code === "EACCES" || code === "EPERM") {
    return fsError("permission_denied", "operation not permitted", path);
  }
  return fsError("io_error", error instanceof Error ? error.message : String(error), path);
}
