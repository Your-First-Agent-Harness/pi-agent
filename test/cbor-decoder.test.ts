import { describe, expect, it } from "vitest";
import { CborError, decodeCbor, encodeCbor } from "../src/protocol/cbor/index.ts";

function fromHex(hex: string): Uint8Array {
  const bytes = new Uint8Array(hex.length / 2);
  for (let index = 0; index < bytes.length; index += 1) {
    bytes[index] = Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16);
  }
  return bytes;
}

/** D83 编码器向量的逆运算：同一批 RFC 8949 向量必须能解回原值。 */
const RFC_VECTORS: Array<[string, unknown]> = [
  ["00", 0],
  ["01", 1],
  ["0a", 10],
  ["17", 23],
  ["1818", 24],
  ["1864", 100],
  ["1903e8", 1000],
  ["1a000f4240", 1_000_000],
  ["1b000000e8d4a51000", 1_000_000_000_000],
  ["20", -1],
  ["29", -10],
  ["3863", -100],
  ["f4", false],
  ["f5", true],
  ["f6", null],
  ["60", ""],
  ["6161", "a"],
  ["6449455446", "IETF"],
  ["80", []],
  ["83010203", [1, 2, 3]],
  ["a0", {}],
  ["a26161016162820203", { a: 1, b: [2, 3] }],
];

describe("decodeCbor RFC 8949 vectors (D84)", () => {
  for (const [hex, expected] of RFC_VECTORS) {
    it(`decodes ${hex} → ${JSON.stringify(expected)}`, () => {
      expect(decodeCbor(fromHex(hex))).toEqual(expected);
    });
  }

  it("decodes float64 values including -0", () => {
    expect(decodeCbor(fromHex("fb3ff8000000000000"))).toBe(1.5);
    expect(decodeCbor(fromHex("fb4059100000000000"))).toBe(100.25);
    const negativeZero = decodeCbor(fromHex("fb8000000000000000"));
    expect(Object.is(negativeZero, -0)).toBe(true);
  });

  it("decodes byte strings as Uint8Array", () => {
    expect(decodeCbor(fromHex("4401020304"))).toEqual(new Uint8Array([1, 2, 3, 4]));
  });

  it("round-trips 64-bit argument integers through the encoder", () => {
    const bigPositive = 2 ** 40;
    expect(decodeCbor(encodeCbor(bigPositive))).toBe(bigPositive);
    expect(decodeCbor(encodeCbor(-bigPositive))).toBe(-bigPositive);
  });

  it("round-trips nested structures with the encoder", () => {
    const value = {
      name: "pi",
      flags: [true, false, null],
      raw: new Uint8Array([9, 8, 7]),
      nested: { ratio: 1.5, empty: [] as unknown[], text: "中文" },
    };
    expect(decodeCbor(encodeCbor(value))).toEqual(value);
  });
});

describe("decodeCbor rejection rules (D84)", () => {
  it("rejects truncated payloads at every structural position", () => {
    for (const hex of ["", "18", "1903", "61", "830102", "a16161", "fb3ff80000000000"]) {
      expect(() => decodeCbor(fromHex(hex)), hex).toThrow(/Truncated CBOR payload/);
    }
  });

  it("rejects trailing data after the first item", () => {
    expect(() => decodeCbor(fromHex("0000"))).toThrow(/trailing data/);
  });

  it("rejects tags and indefinite-length forms", () => {
    expect(() => decodeCbor(fromHex("c000"))).toThrow(/tags are not supported/);
    expect(() => decodeCbor(fromHex("9f0102ff"))).toThrow(/Indefinite-length CBOR arrays/);
    expect(() => decodeCbor(fromHex("7f6161ff"))).toThrow(/Indefinite-length CBOR text strings/);
    expect(() => decodeCbor(fromHex("ff"))).toThrow(/break marker/);
  });

  it("rejects duplicate and non-string map keys", () => {
    expect(() => decodeCbor(fromHex("a2616101616102"))).toThrow(/duplicate key/);
    expect(() => decodeCbor(fromHex("a10102"))).toThrow(/map keys must be strings/);
  });

  it("rejects invalid UTF-8 and non-finite floats", () => {
    expect(() => decodeCbor(fromHex("61ff"))).toThrow(/invalid UTF-8/);
    // fb + 7ff0 0000 0000 0000 是 +Infinity 的 float64 位模式
    const infinityBytes = new Uint8Array([0xfb, 0x7f, 0xf0, 0, 0, 0, 0, 0, 0]);
    expect(() => decodeCbor(infinityBytes)).toThrow(/must be finite/);
  });

  it("rejects unsupported simple values and reserved arguments", () => {
    expect(() => decodeCbor(fromHex("f0"))).toThrow(/Unsupported CBOR simple value/);
    expect(() => decodeCbor(fromHex("f818"))).toThrow(/Unsupported CBOR simple value/);
    // 0x1c = major 0 + additional info 28（RFC 保留）
    expect(() => decodeCbor(fromHex("1c"))).toThrow(/Malformed CBOR additional information/);
  });

  it("enforces depth, container and byte length limits", () => {
    expect(() => decodeCbor(encodeCbor([[[[1]]]]), { maxDepth: 3 })).toThrow(/nesting depth/);
    expect(() => decodeCbor(fromHex("83010203"), { maxContainerLength: 2 })).toThrow(
      /array length/,
    );
    // 声明 4 字节文本但只给 2 字节：readLength 的专属上限先于截断检查触发
    expect(() => decodeCbor(fromHex("647465"), { maxByteLength: 3 })).toThrow(
      /text string length/,
    );
    expect(() => decodeCbor(fromHex("01"), { maxByteLength: 0 })).toThrow(
      /byte length exceeds/,
    );
  });

  it("rejects non-Uint8Array input with a TypeError", () => {
    expect(() => decodeCbor("01" as unknown as Uint8Array)).toThrow(TypeError);
  });

  it("surfaces every rejection as a CborError", () => {
    expect(() => decodeCbor(fromHex("0000"))).toThrow(CborError);
  });
});
