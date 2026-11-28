/**
 * D86：可安全跨越协议边界的服务端错误。
 *
 * PI 源码对照：packages/server/src/errors.ts。
 * code 取自协议 schema 的 ProtocolErrorCode（version 由握手层单独处理），
 * details 必须是 JSON 协议值；任何内部异常都先在这里归一化，再进 response 信封。
 */

import type { JsonValue, ProtocolErrorCode } from "../schemas.ts";

export type ServerOperationErrorCode = Extract<
  ProtocolErrorCode,
  "busy" | "session_locked" | "not_found" | "invalid_request"
>;

export class PiServerError extends Error {
  readonly code: ServerOperationErrorCode;
  readonly details: JsonValue | undefined;

  constructor(code: ServerOperationErrorCode, message: string, details?: JsonValue) {
    super(message);
    this.name = "PiServerError";
    this.code = code;
    this.details = details;
  }
}

export class SessionBusyError extends PiServerError {
  constructor(message = "Session is busy", details?: JsonValue) {
    super("busy", message, details);
    this.name = "SessionBusyError";
  }
}

export class SessionLockedError extends PiServerError {
  constructor(message = "Session is locked", details?: JsonValue) {
    super("session_locked", message, details);
    this.name = "SessionLockedError";
  }
}

export class SessionNotFoundError extends PiServerError {
  constructor(message = "Session was not found", details?: JsonValue) {
    super("not_found", message, details);
    this.name = "SessionNotFoundError";
  }
}
