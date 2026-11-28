/**
 * D27：Result<T, E> 错误模型。
 *
 * PI 源码对照：packages/agent/src/harness/env/nodejs.ts 的 Result 返回风格
 * 与 agent-harness.md「Error handling」。
 * 能力层（文件系统/进程）用 Result 表达预期失败，不 throw；
 * 编排层（Session/Harness）才抛带类型的错误。
 */

export type Result<T, E> =
  | { ok: true; value: T }
  | { ok: false; error: E };

export function ok<T>(value: T): Result<T, never> {
  return { ok: true, value };
}

export function err<E>(error: E): Result<never, E> {
  return { ok: false, error };
}

export function unwrap<T, E>(result: Result<T, E>): T {
  if (result.ok) {
    return result.value;
  }
  throw new Error(`unwrap called on error Result: ${String(result.error)}`);
}

export function mapResult<T, U, E>(
  result: Result<T, E>,
  fn: (value: T) => U,
): Result<U, E> {
  return result.ok ? ok(fn(result.value)) : result;
}

/** 文件系统能力层的预期失败分类。 */
export type FsErrorKind =
  | "not_found"
  | "already_exists"
  | "permission_denied"
  | "is_directory"
  | "invalid_path"
  | "io_error";

export interface FsError {
  kind: FsErrorKind;
  message: string;
  path?: string;
}

export function fsError(
  kind: FsErrorKind,
  message: string,
  path?: string,
): FsError {
  return { kind, message, ...(path ? { path } : {}) };
}
