import { describe, expect, it } from "vitest";
import {
  FrameDecoder,
  FrameError,
  assertCompleteFrame,
  decodeCbor,
  encodeCbor,
  encodeFrame,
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

describe("encodeFrame / assertCompleteFrame (D84)", () => {
  it("prefixes a uint32 big-endian length header", () => {
    const frame = encodeFrame(new Uint8Array([0xab, 0xcd]));
    expect([...frame]).toEqual([0, 0, 0, 2, 0xab, 0xcd]);
  });

  it("encodes empty payloads as a four-byte zero header", () => {
    expect([...encodeFrame(new Uint8Array())]).toEqual([0, 0, 0, 0]);
  });

  it("rejects bad payload types", () => {
    expect(() => encodeFrame("x" as unknown as Uint8Array)).toThrow(TypeError);
  });

  it("accepts exactly one complete frame", () => {
    const frame = encodeFrame(new Uint8Array([1, 2, 3]));
    expect(() => assertCompleteFrame(frame)).not.toThrow();
  });

  it("rejects short, oversized and trailing-byte frames", () => {
    expect(() => assertCompleteFrame(new Uint8Array([0, 0, 0]))).toThrow(
      /complete length prefix/,
    );
    const fiveBytes = encodeFrame(new Uint8Array([1, 2, 3, 4, 5]));
    expect(() => assertCompleteFrame(fiveBytes, { maxFrameLength: 4 })).toThrow(
      /exceeds configured limit/,
    );
    const withTrailing = concat([fiveBytes, new Uint8Array([0xff])]);
    expect(() => assertCompleteFrame(withTrailing)).toThrow(/exactly one complete payload/);
  });
});

describe("FrameDecoder incremental splitting (D84)", () => {
  it("decodes a single frame handed over in one chunk", () => {
    const decoder = new FrameDecoder();
    const payload = new Uint8Array([7, 8, 9]);
    expect(decoder.push(encodeFrame(payload))).toEqual([payload]);
    decoder.end();
  });

  it("survives byte-at-a-time feeding, including a zero-length frame", () => {
    const payloads = [new Uint8Array([1, 2]), new Uint8Array([3, 4, 5]), new Uint8Array()];
    const stream = concat(payloads.map((payload) => encodeFrame(payload)));

    const decoder = new FrameDecoder();
    const received: Uint8Array[] = [];
    for (const byte of stream) {
      received.push(...decoder.push(Uint8Array.of(byte)));
    }
    decoder.end();

    expect(received.map((bytes) => [...bytes])).toEqual([[1, 2], [3, 4, 5], []]);
  });

  it("reassembles frames from arbitrary three-byte chunks (粘包/分片)", () => {
    const payloads = [
      new Uint8Array([1]),
      new Uint8Array([2, 2]),
      new Uint8Array([3, 3, 3]),
      new Uint8Array([4, 4, 4, 4]),
    ];
    const stream = concat(payloads.map((payload) => encodeFrame(payload)));

    const decoder = new FrameDecoder();
    const received: Uint8Array[] = [];
    for (let offset = 0; offset < stream.byteLength; offset += 3) {
      received.push(...decoder.push(stream.subarray(offset, offset + 3)));
    }
    decoder.end();

    expect(received).toEqual(payloads);
  });

  it("buffers a header that arrives in two pushes", () => {
    const decoder = new FrameDecoder();
    const frame = encodeFrame(new Uint8Array([42]));
    expect(decoder.push(frame.subarray(0, 2))).toEqual([]);
    expect(decoder.push(frame.subarray(2))).toEqual([new Uint8Array([42])]);
    decoder.end();
  });

  it("rejects an oversized frame as soon as the header is known, before payload buffering", () => {
    const decoder = new FrameDecoder({ maxFrameLength: 4 });
    const header = new Uint8Array([0, 0, 0, 5]);
    expect(() => decoder.push(header)).toThrow(FrameError);
    expect(() => decoder.push(header)).toThrow(/has failed/);
  });

  it("reports truncated frames only at end()", () => {
    const halfHeader = new FrameDecoder();
    halfHeader.push(new Uint8Array([0, 0]));
    expect(() => halfHeader.end()).toThrow(/Truncated frame/);

    const halfPayload = new FrameDecoder();
    const frame = encodeFrame(new Uint8Array([1, 2, 3, 4, 5]));
    halfPayload.push(frame.subarray(0, 6));
    expect(() => halfPayload.end()).toThrow(/Truncated frame/);
  });

  it("refuses further input after a clean end()", () => {
    const decoder = new FrameDecoder();
    decoder.end();
    expect(() => decoder.push(new Uint8Array([0]))).toThrow(/has ended/);
    expect(() => decoder.end()).toThrow(/has ended/);
  });

  it("rejects non-Uint8Array chunks and invalid options", () => {
    const decoder = new FrameDecoder();
    expect(() => decoder.push("nope" as unknown as Uint8Array)).toThrow(TypeError);
    expect(() => new FrameDecoder({ maxFrameLength: -1 })).toThrow(RangeError);
  });
});

describe("CBOR over framing end-to-end (D84)", () => {
  it("carries encoded messages through byte-at-a-time transport and decodes them", () => {
    const messages = [
      { type: "hello", version: 1 },
      { type: "event", sequence: [1, 2, 3], ok: true },
      { type: "binary", raw: new Uint8Array([0xde, 0xad]) },
    ];
    const stream = concat(messages.map((message) => encodeFrame(encodeCbor(message))));

    const decoder = new FrameDecoder();
    const decoded: unknown[] = [];
    for (const byte of stream) {
      for (const payload of decoder.push(Uint8Array.of(byte))) {
        decoded.push(decodeCbor(payload));
      }
    }
    decoder.end();

    expect(decoded).toEqual(messages);
  });
});
