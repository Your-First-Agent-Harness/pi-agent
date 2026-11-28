import { describe, expect, it } from "vitest";
import {
  ClientMessageDecoder,
  ProtocolValidationError,
  ServerMessageDecoder,
  createClientMessageDecoder,
  createServerMessageDecoder,
  encodeCbor,
  encodeClientMessage,
  encodeFrame,
  encodeServerMessage,
  type ClientHello,
  type ClientMessage,
  type RequestEnvelope,
  type ServerHello,
  type ServerMessage,
} from "../src/protocol/index.ts";

function concat(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.byteLength, 0);
  const output = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.byteLength;
  }
  return output;
}

function clientHello(): ClientHello {
  return { type: "hello", version: 1 };
}

function listRequest(id = "r-1"): RequestEnvelope {
  return { type: "request", id, request: { command: "list" } };
}

function serverHello(): ServerHello {
  return {
    type: "hello",
    version: 1,
    connectionId: "conn-1",
    snapshot: {
      serverId: "srv-1",
      protocolVersion: 1,
      revision: 0,
      sessions: [],
      models: [],
    },
  };
}

describe("protocol codec round trips (D85)", () => {
  it("encodes and decodes a client hello in one chunk", () => {
    const decoder = new ClientMessageDecoder();
    const messages = decoder.push(encodeClientMessage(clientHello()));
    expect(messages).toEqual([clientHello()]);
    decoder.end();
  });

  it("reassembles client messages fed one byte at a time", () => {
    const stream = concat([
      encodeClientMessage(clientHello()),
      encodeClientMessage(listRequest("r-1")),
      encodeClientMessage(listRequest("r-2")),
    ]);
    const decoder = createClientMessageDecoder();
    const received: ClientMessage[] = [];
    for (const byte of stream) {
      received.push(...decoder.push(Uint8Array.of(byte)));
    }
    decoder.end();
    expect(received).toEqual([clientHello(), listRequest("r-1"), listRequest("r-2")]);
  });

  it("reassembles server messages including events and responses", () => {
    const messages: ServerMessage[] = [
      serverHello(),
      { type: "event", event: { type: "session_removed", sessionId: "s-1" } },
      {
        type: "response",
        id: "r-1",
        ok: true,
        result: { command: "list", sessions: [] },
      },
    ];
    const stream = concat(messages.map((message) => encodeServerMessage(message)));
    const decoder = createServerMessageDecoder();
    const received: ServerMessage[] = [];
    for (let offset = 0; offset < stream.byteLength; offset += 7) {
      received.push(...decoder.push(stream.subarray(offset, offset + 7)));
    }
    decoder.end();
    expect(received).toEqual(messages);
  });

  it("rejects invalid messages at encode time before any bytes are produced", () => {
    expect(() =>
      encodeClientMessage({ type: "request" } as unknown as ClientMessage),
    ).toThrow(ProtocolValidationError);
  });
});

describe("handshake ordering (D85)", () => {
  it("requires the client stream to start with hello and forbids a second hello", () => {
    const decoder = new ClientMessageDecoder();
    expect(() => decoder.push(encodeClientMessage(listRequest()))).toThrow(
      /must start with a hello frame/,
    );
    // 失败后锁死，不再接受任何字节
    expect(() => decoder.push(encodeClientMessage(clientHello()))).toThrow(/has failed/);

    const open = new ClientMessageDecoder();
    open.push(encodeClientMessage(clientHello()));
    expect(() => open.push(encodeClientMessage(clientHello()))).toThrow(
      /only hello frame/,
    );
  });

  it("requires the server stream to start with hello or hello_error", () => {
    const eventOnly = new ServerMessageDecoder();
    const eventFrame = encodeServerMessage({
      type: "event",
      event: { type: "session_removed", sessionId: "s-1" },
    });
    expect(() => eventOnly.push(eventFrame)).toThrow(/must start with a hello frame/);

    const helloErrorDecoder = new ServerMessageDecoder();
    const helloError = encodeServerMessage({
      type: "hello_error",
      error: { code: "version", message: "unsupported" },
    });
    expect(helloErrorDecoder.push(helloError)).toHaveLength(1);
    // 握手失败即终态
    expect(() => helloErrorDecoder.push(eventFrame)).toThrow(/has failed/);

    const open = new ServerMessageDecoder();
    open.push(encodeServerMessage(serverHello()));
    expect(() => open.push(encodeServerMessage(serverHello()))).toThrow(
      /handshake frames are only allowed first/,
    );
  });
});

describe("malformed frame handling (D85)", () => {
  it("wraps bad CBOR payloads as ProtocolValidationError and latches failure", () => {
    const decoder = new ClientMessageDecoder();
    expect(() => decoder.push(encodeFrame(Uint8Array.of(0xff)))).toThrow(
      /Invalid client protocol frame/,
    );
    expect(() => decoder.push(new Uint8Array([0]))).toThrow(/has failed/);
  });

  it("rejects CBOR trailing data inside an otherwise complete frame", () => {
    const decoder = new ClientMessageDecoder();
    const payload = concat([encodeCbor(clientHello()), new Uint8Array([0x00])]);
    expect(() => decoder.push(encodeFrame(payload))).toThrow(/trailing data/);
  });

  it("surfaces truncated streams only at end()", () => {
    const decoder = new ClientMessageDecoder();
    const frame = encodeClientMessage(clientHello());
    expect(decoder.push(frame.subarray(0, 3))).toEqual([]);
    expect(() => decoder.end()).toThrow(/Invalid client protocol framing/);
  });

  it("never retains the dirty payload on validation errors", () => {
    const decoder = new ClientMessageDecoder();
    try {
      decoder.push(encodeFrame(Uint8Array.of(0xff)));
      throw new Error("expected failure");
    } catch (error) {
      expect(error).toBeInstanceOf(ProtocolValidationError);
      const ownFields = Object.getOwnPropertyNames(error);
      expect(ownFields.every((key) => ["name", "message", "stack"].includes(key))).toBe(true);
    }
  });

  it("rejects reserved CBOR argument bytes even though the frame itself is complete", () => {
    // 0x1c 是保留 additional information：能切帧、能读字节，但 CBOR 层必须拒绝
    const decoder = new ClientMessageDecoder();
    expect(() => decoder.push(encodeFrame(Uint8Array.of(0x1c)))).toThrow(
      ProtocolValidationError,
    );
  });
});
