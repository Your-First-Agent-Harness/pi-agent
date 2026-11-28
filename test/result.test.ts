import { describe, expect, it } from "vitest";
import {
  err,
  fsError,
  mapResult,
  ok,
  unwrap,
  type Result,
} from "../src/tools/result.ts";

describe("Result", () => {
  it("constructs ok and err variants", () => {
    expect(ok(1)).toEqual({ ok: true, value: 1 });
    expect(err("bad")).toEqual({ ok: false, error: "bad" });
  });

  it("unwraps success and throws on error", () => {
    expect(unwrap(ok("x"))).toBe("x");
    expect(() => unwrap(err("nope"))).toThrow(/unwrap called on error/);
  });

  it("maps only the success branch", () => {
    const success: Result<number, string> = ok(2);
    const failure: Result<number, string> = err("e");
    expect(mapResult(success, (value) => value * 3)).toEqual(ok(6));
    expect(mapResult(failure, (value) => value * 3)).toEqual(err("e"));
  });

  it("narrows fs errors with a stable kind union", () => {
    const error = fsError("not_found", "missing", "a.txt");
    expect(error).toEqual({ kind: "not_found", message: "missing", path: "a.txt" });
    const withoutPath = fsError("io_error", "disk");
    expect(withoutPath.path).toBeUndefined();
  });
});
