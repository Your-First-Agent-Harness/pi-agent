/**
 * D85：协议消息 schema 与手写严格校验器。
 *
 * PI 源码对照：packages/protocol/src/schemas.ts（PI 用 TypeBox 声明 schema、
 * 用 TypeBox/value 的 Check 运行时校验）。教学版零运行时依赖，不引入 TypeBox：
 * 用一组小的手写 validator 组合出同一套严格规则——plain object、固定键集合、
 * 标签联合逐支校验。代价是 schema 与 TypeScript 类型需要手工保持一致，
 * 好处是依赖为 0、错误路径可读、拒绝行为完全可控。
 *
 * 所有校验失败抛 ProtocolValidationError，错误里只带字段路径与原因，
 * 绝不持有或回显原始载荷（脏数据可能含密钥等敏感内容）。
 * D85 只覆盖 hello/envelope/event 与命令子集；snapshot/transcript 完整词汇
 * 随 D86 server 一起扩展。
 */

export const PROTOCOL_VERSION = 1;

/** 协议校验失败：message 只含路径与原因，不保留任何载荷引用。 */
export class ProtocolValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProtocolValidationError";
  }
}

// ---------------------------------------------------------------------------
// 基础校验工具
// ---------------------------------------------------------------------------

type Validator = (value: unknown, path: string) => void;

function fail(path: string, message: string): never {
  throw new ProtocolValidationError(path === "" ? message : `${path}: ${message}`);
}

function describeType(value: unknown): string {
  if (value === null) {
    return "null";
  }
  if (Array.isArray(value)) {
    return "array";
  }
  return typeof value;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value) as object | null;
  return prototype === Object.prototype || prototype === null;
}

interface PropertyRule {
  optional?: boolean;
  validate: Validator;
}

/** 严格对象：未知属性拒绝、必填属性缺失拒绝，再逐属性递归校验。 */
function strictObject(rules: Record<string, PropertyRule>): Validator {
  const allowedKeys = new Set(Object.keys(rules));
  return (value, path) => {
    if (!isPlainObject(value)) {
      fail(path, `expected plain object, got ${describeType(value)}`);
    }
    for (const key of Object.keys(value)) {
      if (!allowedKeys.has(key)) {
        fail(path === "" ? key : `${path}.${key}`, "unknown property");
      }
    }
    for (const [key, rule] of Object.entries(rules)) {
      const childPath = path === "" ? key : `${path}.${key}`;
      if (!Object.hasOwn(value, key)) {
        if (!rule.optional) {
          fail(childPath, "missing required property");
        }
        continue;
      }
      rule.validate(value[key], childPath);
    }
  };
}

function literal<const T extends string | number | boolean>(expected: T): Validator {
  return (value, path) => {
    if (value !== expected) {
      fail(path, `expected literal ${JSON.stringify(expected)}, got ${JSON.stringify(value)}`);
    }
  };
}

function oneOfLiterals<const T extends string | number>(allowed: readonly T[]): Validator {
  const set = new Set<unknown>(allowed);
  return (value, path) => {
    if (!set.has(value)) {
      fail(path, `expected one of ${allowed.join(" | ")}, got ${JSON.stringify(value)}`);
    }
  };
}

const nonEmptyString: Validator = (value, path) => {
  if (typeof value !== "string" || value.length === 0) {
    fail(path, "expected non-empty string");
  }
};

const anyString: Validator = (value, path) => {
  if (typeof value !== "string") {
    fail(path, `expected string, got ${describeType(value)}`);
  }
};

const booleanValue: Validator = (value, path) => {
  if (typeof value !== "boolean") {
    fail(path, `expected boolean, got ${describeType(value)}`);
  }
};

function integerWithMinimum(minimum: number): Validator {
  return (value, path) => {
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < minimum) {
      fail(path, `expected safe integer >= ${minimum}, got ${JSON.stringify(value)}`);
    }
  };
}

function arrayOf(item: Validator): Validator {
  return (value, path) => {
    if (!Array.isArray(value)) {
      fail(path, `expected array, got ${describeType(value)}`);
    }
    value.forEach((entry, index) => item(entry, `${path}[${index}]`));
  };
}

/** JSON 协议值递归校验：拒绝 Uint8Array/ class 实例/循环引用。 */
function assertProtocolValue(value: unknown, ancestors: Set<object> = new Set()): void {
  if (value === null || typeof value === "boolean" || typeof value === "number" || typeof value === "string") {
    return;
  }
  if (typeof value !== "object") {
    throw new ProtocolValidationError(`protocol values must be JSON-like, got ${describeType(value)}`);
  }
  if (ancestors.has(value)) {
    throw new ProtocolValidationError("protocol values must not contain cycles");
  }
  if (!isPlainObject(value) && !Array.isArray(value)) {
    throw new ProtocolValidationError(
      `protocol values must be plain objects or arrays, got ${describeType(value)}`,
    );
  }
  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      value.forEach((entry) => assertProtocolValue(entry, ancestors));
    } else {
      for (const entry of Object.values(value)) {
        assertProtocolValue(entry, ancestors);
      }
    }
  } finally {
    ancestors.delete(value);
  }
}

// ---------------------------------------------------------------------------
// 共享词汇
// ---------------------------------------------------------------------------

export const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export type ThinkingLevel = (typeof THINKING_LEVELS)[number];

export const SESSION_PHASES = [
  "idle",
  "turn",
  "compaction",
  "branch_summary",
  "retry",
] as const;
export type SessionPhase = (typeof SESSION_PHASES)[number];

export const PROTOCOL_ERROR_CODES = [
  "version",
  "busy",
  "session_locked",
  "not_found",
  "invalid_request",
] as const;
export type ProtocolErrorCode = (typeof PROTOCOL_ERROR_CODES)[number];

export interface ModelRef {
  provider: string;
  id: string;
}

const modelRefValidator = strictObject({
  provider: { validate: nonEmptyString },
  id: { validate: nonEmptyString },
});

/** 教学精简版：cost/input/supportedThinkingLevels 留给 D86 扩展。 */
export interface ModelMetadata {
  provider: string;
  id: string;
  name: string;
  api: string;
  reasoning: boolean;
  contextWindow: number;
  maxTokens: number;
  authenticated: boolean;
}

const modelMetadataValidator = strictObject({
  provider: { validate: nonEmptyString },
  id: { validate: nonEmptyString },
  name: { validate: nonEmptyString },
  api: { validate: nonEmptyString },
  reasoning: { validate: booleanValue },
  contextWindow: { validate: integerWithMinimum(1) },
  maxTokens: { validate: integerWithMinimum(1) },
  authenticated: { validate: booleanValue },
});

export type JsonValue =
  | null
  | boolean
  | number
  | string
  | JsonValue[]
  | { [key: string]: JsonValue };

const jsonValueValidator: Validator = (value, path) => {
  try {
    assertProtocolValue(value);
  } catch (error) {
    if (error instanceof ProtocolValidationError) {
      fail(path, error.message);
    }
    throw error;
  }
};

export interface ProtocolError {
  code: ProtocolErrorCode;
  message: string;
  details?: JsonValue;
}

const protocolErrorValidator = strictObject({
  code: { validate: oneOfLiterals(PROTOCOL_ERROR_CODES) },
  message: { validate: anyString },
  details: { optional: true, validate: jsonValueValidator },
});

// ---------------------------------------------------------------------------
// snapshot 词汇（D85 精简版，D86 随 server 扩充）
// ---------------------------------------------------------------------------

export interface SessionSummary {
  id: string;
  name?: string;
  cwd: string;
  createdAt: number;
  updatedAt: number;
  phase: SessionPhase;
  model: ModelRef;
  thinkingLevel: ThinkingLevel;
  attached: boolean;
  locked: boolean;
}

const sessionSummaryValidator = strictObject({
  id: { validate: nonEmptyString },
  name: { optional: true, validate: anyString },
  cwd: { validate: nonEmptyString },
  createdAt: { validate: integerWithMinimum(0) },
  updatedAt: { validate: integerWithMinimum(0) },
  phase: { validate: oneOfLiterals(SESSION_PHASES) },
  model: { validate: modelRefValidator },
  thinkingLevel: { validate: oneOfLiterals(THINKING_LEVELS) },
  attached: { validate: booleanValue },
  locked: { validate: booleanValue },
});

/** 教学版 transcript 先用 JsonValue 承载；D86 落具体 TranscriptItem 词汇。 */
export interface SessionSnapshot extends SessionSummary {
  revision: number;
  transcript: JsonValue[];
  queuedSteer: JsonValue[];
  queuedSteerCount: number;
}

const sessionSnapshotValidator: Validator = (value, path) => {
  strictObject({
    id: { validate: nonEmptyString },
    name: { optional: true, validate: anyString },
    cwd: { validate: nonEmptyString },
    createdAt: { validate: integerWithMinimum(0) },
    updatedAt: { validate: integerWithMinimum(0) },
    phase: { validate: oneOfLiterals(SESSION_PHASES) },
    model: { validate: modelRefValidator },
    thinkingLevel: { validate: oneOfLiterals(THINKING_LEVELS) },
    attached: { validate: booleanValue },
    locked: { validate: booleanValue },
    revision: { validate: integerWithMinimum(0) },
    transcript: { validate: arrayOf(jsonValueValidator) },
    queuedSteer: { validate: arrayOf(jsonValueValidator) },
    queuedSteerCount: { validate: integerWithMinimum(0) },
  })(value, path);
};

export interface ServerSnapshot {
  serverId: string;
  protocolVersion: typeof PROTOCOL_VERSION;
  revision: number;
  sessions: SessionSummary[];
  models: ModelMetadata[];
}

const serverSnapshotValidator = strictObject({
  serverId: { validate: nonEmptyString },
  protocolVersion: { validate: literal(PROTOCOL_VERSION) },
  revision: { validate: integerWithMinimum(0) },
  sessions: { validate: arrayOf(sessionSummaryValidator) },
  models: { validate: arrayOf(modelMetadataValidator) },
});

// ---------------------------------------------------------------------------
// 命令（client → server 的 request 载荷）
// ---------------------------------------------------------------------------

export type Command =
  | { command: "list" }
  | {
      command: "create";
      cwd?: string;
      name?: string;
      model?: ModelRef;
      thinkingLevel?: ThinkingLevel;
    }
  | { command: "attach"; sessionId: string }
  | { command: "detach"; sessionId: string }
  | { command: "prompt"; sessionId: string; text: string }
  | { command: "steer"; sessionId: string; text: string }
  | { command: "abort"; sessionId: string }
  | { command: "set_model"; sessionId: string; model: ModelRef }
  | { command: "set_thinking"; sessionId: string; thinkingLevel: ThinkingLevel };

const sessionIdRule = { validate: nonEmptyString } as const;

const commandValidators: Record<string, Validator> = {
  list: strictObject({ command: { validate: literal("list") } }),
  create: strictObject({
    command: { validate: literal("create") },
    cwd: { optional: true, validate: nonEmptyString },
    name: { optional: true, validate: anyString },
    model: { optional: true, validate: modelRefValidator },
    thinkingLevel: { optional: true, validate: oneOfLiterals(THINKING_LEVELS) },
  }),
  attach: strictObject({ command: { validate: literal("attach") }, sessionId: sessionIdRule }),
  detach: strictObject({ command: { validate: literal("detach") }, sessionId: sessionIdRule }),
  prompt: strictObject({
    command: { validate: literal("prompt") },
    sessionId: sessionIdRule,
    text: { validate: anyString },
  }),
  steer: strictObject({
    command: { validate: literal("steer") },
    sessionId: sessionIdRule,
    text: { validate: anyString },
  }),
  abort: strictObject({ command: { validate: literal("abort") }, sessionId: sessionIdRule }),
  set_model: strictObject({
    command: { validate: literal("set_model") },
    sessionId: sessionIdRule,
    model: { validate: modelRefValidator },
  }),
  set_thinking: strictObject({
    command: { validate: literal("set_thinking") },
    sessionId: sessionIdRule,
    thinkingLevel: { validate: oneOfLiterals(THINKING_LEVELS) },
  }),
};

const commandValidator: Validator = (value, path) => {
  if (!isPlainObject(value) || typeof value.command !== "string") {
    fail(path, "expected a command object with a string command tag");
  }
  const validator = commandValidators[value.command];
  if (validator === undefined) {
    fail(`${path}.command`, `unknown command ${JSON.stringify(value.command)}`);
  }
  validator(value, path);
};

export type CommandResult =
  | { command: "list"; sessions: SessionSummary[] }
  | { command: "detach"; sessionId: string }
  | { command: "create" | "attach" | "prompt" | "steer" | "abort" | "set_model" | "set_thinking"; session: SessionSnapshot };

export type ResultForCommand<T extends Command> =
  T extends { command: "list" } ? { command: "list"; sessions: SessionSummary[] } :
  T extends { command: "detach" } ? { command: "detach"; sessionId: string } :
  T extends { command: "create" | "attach" | "prompt" | "steer" | "abort" | "set_model" | "set_thinking" }
    ? { command: T["command"]; session: SessionSnapshot }
    : never;


const commandResultValidator: Validator = (value, path) => {
  if (!isPlainObject(value) || typeof value.command !== "string") {
    fail(path, "expected a command result with a string command tag");
  }
  switch (value.command) {
    case "list":
      strictObject({
        command: { validate: literal("list") },
        sessions: { validate: arrayOf(sessionSummaryValidator) },
      })(value, path);
      return;
    case "detach":
      strictObject({
        command: { validate: literal("detach") },
        sessionId: sessionIdRule,
      })(value, path);
      return;
    case "create":
    case "attach":
    case "prompt":
    case "steer":
    case "abort":
    case "set_model":
    case "set_thinking":
      strictObject({
        command: { validate: literal(value.command) },
        session: { validate: sessionSnapshotValidator },
      })(value, path);
      return;
    default:
      fail(`${path}.command`, `unknown command result ${JSON.stringify(value.command)}`);
  }
};

// ---------------------------------------------------------------------------
// server → client 事件
// ---------------------------------------------------------------------------

export type ServerEvent =
  | { type: "server_snapshot"; snapshot: ServerSnapshot }
  | { type: "session_snapshot"; snapshot: SessionSnapshot }
  | { type: "session_progress"; sessionId: string; progress: JsonValue }
  | { type: "session_removed"; sessionId: string };

const serverEventValidator: Validator = (value, path) => {
  if (!isPlainObject(value) || typeof value.type !== "string") {
    fail(path, "expected an event object with a string type tag");
  }
  switch (value.type) {
    case "server_snapshot":
      strictObject({
        type: { validate: literal("server_snapshot") },
        snapshot: { validate: serverSnapshotValidator },
      })(value, path);
      return;
    case "session_snapshot":
      strictObject({
        type: { validate: literal("session_snapshot") },
        snapshot: { validate: sessionSnapshotValidator },
      })(value, path);
      return;
    case "session_progress":
      strictObject({
        type: { validate: literal("session_progress") },
        sessionId: sessionIdRule,
        progress: { validate: jsonValueValidator },
      })(value, path);
      return;
    case "session_removed":
      strictObject({
        type: { validate: literal("session_removed") },
        sessionId: sessionIdRule,
      })(value, path);
      return;
    default:
      fail(`${path}.type`, `unknown event type ${JSON.stringify(value.type)}`);
  }
};

// ---------------------------------------------------------------------------
// 消息信封
// ---------------------------------------------------------------------------

export interface ClientHello {
  type: "hello";
  version: number;
}

export interface RequestEnvelope {
  type: "request";
  id: string;
  request: Command;
}

export type ClientMessage = ClientHello | RequestEnvelope;

const clientHelloValidator = strictObject({
  type: { validate: literal("hello") },
  // 版本刻意要求整数：禁止 "1" 这类会被弱比较吞掉的字符串协商。
  version: { validate: integerWithMinimum(0) },
});

const requestEnvelopeValidator = strictObject({
  type: { validate: literal("request") },
  id: { validate: nonEmptyString },
  request: { validate: commandValidator },
});

export interface ServerHello {
  type: "hello";
  version: typeof PROTOCOL_VERSION;
  connectionId: string;
  snapshot: ServerSnapshot;
}

export interface ServerHelloError {
  type: "hello_error";
  error: ProtocolError;
}

export type ResponseEnvelope =
  | { type: "response"; id: string; ok: true; result: CommandResult }
  | { type: "response"; id: string; ok: false; error: ProtocolError };

export interface EventEnvelope {
  type: "event";
  event: ServerEvent;
}

export type ServerMessage = ServerHello | ServerHelloError | ResponseEnvelope | EventEnvelope;

const serverHelloValidator = strictObject({
  type: { validate: literal("hello") },
  version: { validate: literal(PROTOCOL_VERSION) },
  connectionId: { validate: nonEmptyString },
  snapshot: { validate: serverSnapshotValidator },
});

const serverHelloErrorValidator = strictObject({
  type: { validate: literal("hello_error") },
  error: { validate: protocolErrorValidator },
});

const responseEnvelopeValidator: Validator = (value, path) => {
  if (!isPlainObject(value) || typeof value.ok !== "boolean") {
    fail(path, "expected a response envelope with a boolean ok flag");
  }
  if (value.ok) {
    strictObject({
      type: { validate: literal("response") },
      id: { validate: nonEmptyString },
      ok: { validate: literal(true) },
      result: { validate: commandResultValidator },
    })(value, path);
  } else {
    strictObject({
      type: { validate: literal("response") },
      id: { validate: nonEmptyString },
      ok: { validate: literal(false) },
      error: { validate: protocolErrorValidator },
    })(value, path);
  }
};

const eventEnvelopeValidator = strictObject({
  type: { validate: literal("event") },
  event: { validate: serverEventValidator },
});

// ---------------------------------------------------------------------------
// 对外解析入口：先过 JSON 结构闸，再走严格 schema
// ---------------------------------------------------------------------------

export function parseClientMessage(value: unknown): ClientMessage {
  assertProtocolValue(value);
  if (!isPlainObject(value) || typeof value.type !== "string") {
    fail("", "client message must be an object with a string type tag");
  }
  if (value.type === "hello") {
    clientHelloValidator(value, "");
    return value as unknown as ClientMessage;
  }
  if (value.type === "request") {
    requestEnvelopeValidator(value, "");
    return value as unknown as ClientMessage;
  }
  fail("type", `unknown client message type ${JSON.stringify(value.type)}`);
}

export function parseServerMessage(value: unknown): ServerMessage {
  assertProtocolValue(value);
  if (!isPlainObject(value) || typeof value.type !== "string") {
    fail("", "server message must be an object with a string type tag");
  }
  switch (value.type) {
    case "hello":
      serverHelloValidator(value, "");
      return value as unknown as ServerMessage;
    case "hello_error":
      serverHelloErrorValidator(value, "");
      return value as unknown as ServerMessage;
    case "response":
      responseEnvelopeValidator(value, "");
      return value as unknown as ServerMessage;
    case "event":
      eventEnvelopeValidator(value, "");
      return value as unknown as ServerMessage;
    default:
      fail("type", `unknown server message type ${JSON.stringify(value.type)}`);
  }
}

export function isSupportedProtocolVersion(version: number): version is typeof PROTOCOL_VERSION {
  return Number.isSafeInteger(version) && version === PROTOCOL_VERSION;
}
