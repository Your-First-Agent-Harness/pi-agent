/**
 * D30：路径保护。
 *
 * PI 源码对照：packages/agent/src/harness/tools/path-utils.ts、
 * coding-agent/core/project-trust.ts。
 * 所有文件工具的路径都必须先经根目录约束：解析后仍在根内才放行，
 * 拦截 `..` 越界与根外绝对路径；敏感文件名默认拒绝。
 */

import { isAbsolute, join, resolve, sep, relative } from "node:path";
import type { FsError } from "./result.ts";
import { err, fsError, ok, type Result } from "./result.ts";

const PROTECTED_NAMES = new Set([".env", ".env.local"]);

export function isProtectedPath(path: string): boolean {
  const segments = path.split(/[/\\]/).filter(Boolean);
  return segments.some((segment) => PROTECTED_NAMES.has(segment));
}

/**
 * 把目标路径解析为根目录内的绝对路径。
 * 相对路径相对 root；绝对路径必须位于 root 之内。
 */
export function resolveWithin(
  root: string,
  target: string,
): Result<string, FsError> {
  if (isProtectedPath(target)) {
    return err(fsError("permission_denied", "protected file name", target));
  }

  const rootAbsolute = resolve(root);
  const candidate = isAbsolute(target)
    ? resolve(target)
    : resolve(join(rootAbsolute, target));
  const rel = relative(rootAbsolute, candidate);

  const escapes =
    rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel);
  if (escapes) {
    return err(
      fsError("invalid_path", "path escapes the workspace root", target),
    );
  }
  return ok(candidate);
}
