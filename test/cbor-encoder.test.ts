import { describe, expect, it } from "vitest";
import { CborError, encodeCbor } from "../src/protocol/cbor/index.ts";

function hex(bytes: Uint8Array): string {
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** RFC 8949 Appendix A 核心确定性向量（教学子集覆盖部分）。 */
const RFC_VECTORS: Array<[unknown, string]> = [
  [0, "00"],
  [1, "01"],
  [10, "0a"],
  [23, "17"],
  [24, "1818"],
  [100, "1864"],
  [1000, "1903e8"],
  [1_000_000, "1a000f4240"],
  [1_000_000_000_000, "1b000000e8d4a51000"],
  [-1, "20"],
  [-10, "29"],
  [-100, "3863"],
  [false, "f4"],
  [true, "f5"],
  [null, "f6"],
  ["", "60"],
  ["a", "6161"],
  ["IETF", "6449455446"],
  [[], "80"],
  [[1, 2, 3], "83010203"],
  [{}, "a0"],
  [{ a: 1, b: [2, 3] }, "a26161016162820203"],
];

describe("encodeCbor RFC 8949 vectors (D83)", () => {
  for (const [value, expected] of RFC_VECTORS) {
    it(`encodes ${JSON.stringify(value)} → ${expected}`, () => {
      expect(hex(encodeCbor(value))).toBe(expected);
    });
  }

  it("encodes float64 including -0 and fractional values", () => {
    expect(hex(encodeCbor(1.5))).toBe("fb3ff8000000000000");
    expect(hex(encodeCbor(-0))).toBe("fb8000000000000000");
    expect(hex(encodeCbor(100.25))).toBe("fb4059100000000000");
  });

  it("encodes byte strings with major type 2", () => {
    expect(hex(encodeCbor(new Uint8Array([1, 2, 3, 4])))).toBe("4401020304");
  });

  it("uses the shortest argument form", () => {
    // 23 内联、24 走单字节扩展，不能多写长度
    expect(hex(encodeCbor(23))).toBe("17");
    expect(hex(encodeCbor(24))).toBe("1818");
  });
});

describe("encodeCbor rejection rules (D83)", () => {
  it("rejects non-finite numbers", () => {
    expect(() => encodeCbor(Number.NaN)).toThrow(CborError);
    expect(() => encodeCbor(Number.POSITIVE_INFINITY)).toThrow(/finite/);
  });

  it("rejects integers beyond safe range", () => {
    expect(() => encodeCbor(Number.MAX_SAFE_INTEGER + 1)).toThrow(/safe JavaScript integers/);
  });

  it("rejects sparse arrays and undefined values", () => {
    const sparse: unknown[] = [1];
    sparse[3] = 4;
    expect(() => encodeCbor(sparse)).toThrow(/holes/);
    expect(() => encodeCbor([1, undefined])).toThrow(/undefined/);
  });

  it("rejects cycles in arrays and maps", () => {
    const cyclic: unknown[] = [];
    cyclic.push(cyclic);
    expect(() => encodeCbor(cyclic)).toThrow(/cycles/);
    const mapCycle: Record<string, unknown> = {};
    mapCycle.self = mapCycle;
    expect(() => encodeCbor(mapCycle)).toThrow(/cycles/);
  });

  it("rejects nesting deeper than the configured depth", () => {
    let value: unknown = 1;
    for (let i = 0; i < 10; i += 1) {
      value = [value];
    }
    expect(() => encodeCbor(value, { maxDepth: 5 })).toThrow(/nesting depth/);
  });

  it("rejects unsupported value types and symbol keys", () => {
    expect(() => encodeCbor(undefined)).toThrow(/Unsupported/);
    expect(() => encodeCbor(new Map([["a", 1]]))).toThrow(/Unsupported/);
    const symbolKey = { [Symbol.for("x")]: 1 };
    expect(() => encodeCbor(symbolKey)).toThrow(/map keys must be strings/);
  });

  it("enforces byte and container length limits", () => {
    expect(() => encodeCbor("x".repeat(100), { maxByteLength: 10 })).toThrow(/text string length/);
    expect(() => encodeCbor([1, 2, 3], { maxContainerLength: 2 })).toThrow(/array length/);
  });

  it("skips undefined map entries but keeps declared order", () => {
    const encoded = hex(encodeCbor({ a: 1, skip: undefined, b: 2 }));
    // 两个条目：a=1、b=2
    expect(encoded).toBe(hex(encodeCbor({ a: 1, b: 2 })));
  });
});
