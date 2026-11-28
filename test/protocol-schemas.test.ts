import { describe, expect, it } from "vitest";
import {
  PROTOCOL_VERSION,
  ProtocolValidationError,
  isSupportedProtocolVersion,
  parseClientMessage,
  parseServerMessage,
  type ClientHello,
  type Command,
  type ModelRef,
  type ServerHello,
  type ServerSnapshot,
  type SessionSnapshot,
  type SessionSummary,
} from "../src/protocol/schemas.ts";

function modelRef(): ModelRef {
  return { provider: "faux", id: "example" };
}

function sessionSummary(): SessionSummary {
  return {
    id: "s-1",
    cwd: "/tmp/demo",
    createdAt: 100,
    updatedAt: 200,
    phase: "idle",
    model: modelRef(),
    thinkingLevel: "off",
    attached: false,
    locked: false,
  };
}

function sessionSnapshot(): SessionSnapshot {
  return {
    ...sessionSummary(),
    revision: 3,
    transcript: [{ id: "m-1", role: "user" }],
    queuedSteer: [],
    queuedSteerCount: 0,
  };
}

function serverSnapshot(): ServerSnapshot {
  return {
    serverId: "srv-1",
    protocolVersion: PROTOCOL_VERSION,
    revision: 1,
    sessions: [sessionSummary()],
    models: [
      {
        provider: "faux",
        id: "example",
        name: "Example",
        api: "openai-compatible",
        reasoning: false,
        contextWindow: 8192,
        maxTokens: 1024,
        authenticated: true,
      },
    ],
  };
}

function clientHello(): ClientHello {
  return { type: "hello", version: 1 };
}

function serverHello(): ServerHello {
  return {
    type: "hello",
    version: PROTOCOL_VERSION,
    connectionId: "conn-1",
    snapshot: serverSnapshot(),
  };
}

const ALL_COMMANDS: Command[] = [
  { command: "list" },
  { command: "create" },
  { command: "create", cwd: "/tmp/x", name: "demo", model: modelRef(), thinkingLevel: "low" },
  { command: "attach", sessionId: "s-1" },
  { command: "detach", sessionId: "s-1" },
  { command: "prompt", sessionId: "s-1", text: "hello" },
  { command: "steer", sessionId: "s-1", text: "steer" },
  { command: "abort", sessionId: "s-1" },
  { command: "set_model", sessionId: "s-1", model: modelRef() },
  { command: "set_thinking", sessionId: "s-1", thinkingLevel: "max" },
];

describe("schema happy paths (D85)", () => {
  it("accepts a client hello and every documented command", () => {
    expect(parseClientMessage(clientHello())).toEqual(clientHello());
    for (const command of ALL_COMMANDS) {
      const envelope = { type: "request" as const, id: "r-1", request: command };
      expect(parseClientMessage(envelope)).toEqual(envelope);
    }
  });

  it("accepts every documented server message variant", () => {
    expect(parseServerMessage(serverHello())).toEqual(serverHello());
    expect(
      parseServerMessage({ type: "hello_error", error: { code: "version", message: "bad" } }),
    ).toBeTruthy();
    expect(
      parseServerMessage({
        type: "response",
        id: "r-1",
        ok: true,
        result: { command: "list", sessions: [] },
      }),
    ).toBeTruthy();
    expect(
      parseServerMessage({
        type: "response",
        id: "r-2",
        ok: false,
        error: { code: "busy", message: "turn running", details: { retryAfter: 5 } },
      }),
    ).toBeTruthy();
    const events = [
      { type: "server_snapshot", snapshot: serverSnapshot() },
      { type: "session_snapshot", snapshot: sessionSnapshot() },
      { type: "session_progress", sessionId: "s-1", progress: { kind: "item_started" } },
      { type: "session_removed", sessionId: "s-1" },
    ];
    for (const event of events) {
      expect(parseServerMessage({ type: "event", event })).toBeTruthy();
    }
  });
});

describe("schema strict-object rejection (D85)", () => {
  it("rejects unknown properties at every nesting level", () => {
    expect(() => parseClientMessage({ ...clientHello(), extra: 1 })).toThrow(
      /unknown property/,
    );
    expect(() =>
      parseClientMessage({
        type: "request",
        id: "r-1",
        request: { command: "attach", sessionId: "s-1", unexpected: true },
      }),
    ).toThrow(/unknown property/);
    expect(() =>
      parseClientMessage({
        type: "request",
        id: "r-1",
        request: { command: "set_model", sessionId: "s-1", model: { ...modelRef(), bogus: "x" } },
      }),
    ).toThrow(/unknown property/);
  });

  it("rejects missing required properties with a field path", () => {
    expect(() => parseClientMessage({ type: "request", id: "r-1" })).toThrow(
      /request: missing required property/,
    );
    expect(() =>
      parseClientMessage({ type: "request", id: "r-1", request: { command: "attach" } }),
    ).toThrow(/sessionId: missing required property/);
  });

  it("rejects unknown tags and enum literals", () => {
    expect(() => parseClientMessage({ type: "nope" })).toThrow(/unknown client message type/);
    expect(() => parseServerMessage({ type: "nope" })).toThrow(/unknown server message type/);
    expect(() =>
      parseClientMessage({
        type: "request",
        id: "r-1",
        request: { command: "frobnicate" },
      }),
    ).toThrow(/unknown command/);
    expect(() =>
      parseServerMessage({ type: "hello_error", error: { code: "nope", message: "x" } }),
    ).toThrow(/one of/);
    const badPhase = { ...sessionSummary(), phase: "napping" };
    expect(() =>
      parseServerMessage({
        type: "event",
        event: { type: "server_snapshot", snapshot: { ...serverSnapshot(), sessions: [badPhase] } },
      }),
    ).toThrow(/one of/);
  });

  it("rejects weak or wrong primitive types", () => {
    // 版本协商不接受字符串弱比较
    expect(() => parseClientMessage({ type: "hello", version: "1" })).toThrow(/safe integer/);
    expect(() => parseClientMessage({ type: "hello", version: -1 })).toThrow(/>= 0/);
    expect(() =>
      parseClientMessage({ type: "request", id: "", request: { command: "list" } }),
    ).toThrow(/non-empty string/);
    expect(() =>
      parseServerMessage({
        type: "response",
        id: "r-1",
        ok: "true",
        result: { command: "list", sessions: [] },
      }),
    ).toThrow(/boolean/);
    expect(() =>
      parseServerMessage({ ...serverHello(), version: 2 }),
    ).toThrow(/expected literal 1/);
  });

  it("rejects response envelopes whose payload does not match the ok flag", () => {
    expect(() =>
      parseServerMessage({ type: "response", id: "r-1", ok: true, error: { code: "busy", message: "x" } }),
    ).toThrow(/unknown property|missing required property/);
    expect(() =>
      parseServerMessage({
        type: "response",
        id: "r-1",
        ok: false,
        result: { command: "list", sessions: [] },
      }),
    ).toThrow(/unknown property|missing required property/);
  });
});

describe("schema structural JSON gate (D85)", () => {
  it("rejects byte strings, class instances and cycles before schema inspection", () => {
    expect(() => parseClientMessage(new Uint8Array([1]))).toThrow(
      /plain objects or arrays/,
    );
    expect(() => parseClientMessage(new Map([["a", 1]]))).toThrow(/plain objects or arrays/);
    const cyclic: Record<string, unknown> = { type: "hello", version: 1 };
    cyclic.self = cyclic;
    expect(() => parseClientMessage(cyclic)).toThrow(/cycles/);
  });

  it("never attaches the dirty payload to the validation error", () => {
    const secret = { type: "hello", version: "1", token: "super-secret" };
    try {
      parseClientMessage(secret);
      throw new Error("expected validation failure");
    } catch (error) {
      expect(error).toBeInstanceOf(ProtocolValidationError);
      const ownFields = Object.getOwnPropertyNames(error);
      expect(ownFields.every((key) => ["name", "message", "stack"].includes(key))).toBe(true);
      expect(JSON.stringify(error)).not.toContain("super-secret");
    }
  });

  it("exposes the supported version predicate", () => {
    expect(isSupportedProtocolVersion(1)).toBe(true);
    expect(isSupportedProtocolVersion(0)).toBe(false);
    expect(isSupportedProtocolVersion(1.5)).toBe(false);
  });
});
