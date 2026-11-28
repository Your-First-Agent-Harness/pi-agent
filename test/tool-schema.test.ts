import { describe, expect, it, vi } from "vitest";
import { executeToolCall } from "../src/agent/tool-execution.ts";
import {
  type ToolSchema,
  validateToolArguments,
} from "../src/agent/tool-schema.ts";
import { toolCallBlock } from "../src/ai/types.ts";

const readSchema: ToolSchema = {
  type: "object",
  properties: {
    path: { type: "string", description: "file path" },
    limit: { type: "number" },
  },
  required: ["path"],
};

describe("validateToolArguments", () => {
  it("accepts valid arguments including extra nested types", () => {
    expect(
      validateToolArguments(readSchema, { path: "a.txt", limit: 10 }),
    ).toEqual({ ok: true });
  });

  it("rejects missing required properties", () => {
    const result = validateToolArguments(readSchema, { limit: 10 });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.join(" ")).toContain("path");
    }
  });

  it("rejects wrong primitive types", () => {
    const result = validateToolArguments(readSchema, { path: 42 });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors[0]).toContain("expected string");
    }
  });

  it("rejects unknown properties by default", () => {
    const result = validateToolArguments(readSchema, {
      path: "a.txt",
      rogue: true,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors).toContain("rogue: unknown property");
    }
  });

  it("validates enum values and array items", () => {
    const schema: ToolSchema = {
      type: "object",
      properties: {
        mode: { type: "string", enum: ["fast", "safe"] },
        paths: { type: "array", items: { type: "string" } },
      },
      required: ["mode", "paths"],
    };

    expect(
      validateToolArguments(schema, { mode: "fast", paths: ["a", "b"] }),
    ).toEqual({ ok: true });
    const badEnum = validateToolArguments(schema, {
      mode: "weird",
      paths: [],
    });
    expect(badEnum.ok).toBe(false);
    const badItem = validateToolArguments(schema, {
      mode: "safe",
      paths: [1],
    });
    expect(badItem.ok).toBe(false);
  });

  it("accepts additional properties when explicitly allowed", () => {
    const open: ToolSchema = {
      type: "object",
      properties: { a: { type: "string" } },
      additionalProperties: true,
    };
    expect(validateToolArguments(open, { a: "x", b: 1 })).toEqual({ ok: true });
  });
});

describe("executeToolCall schema gate (D21)", () => {
  it("does not call execute when arguments fail validation", async () => {
    const execute = vi.fn(async () => "should not run");
    const result = await executeToolCall(
      toolCallBlock("read", { limit: 1 }, "c1"),
      [{ name: "read", description: "", parameters: readSchema, execute }],
      undefined,
    );

    expect(result.isError).toBe(true);
    expect(execute).not.toHaveBeenCalled();
    if (result.content[0]?.type === "text") {
      expect(result.content[0].text).toContain("Invalid arguments");
    }
  });

  it("runs execute for valid arguments", async () => {
    const execute = vi.fn(
      async (args: Record<string, unknown>) => `read ${String(args.path)}`,
    );
    const result = await executeToolCall(
      toolCallBlock("read", { path: "a.txt" }, "c2"),
      [{ name: "read", description: "", parameters: readSchema, execute }],
      undefined,
    );

    expect(execute).toHaveBeenCalledOnce();
    expect(result.isError).toBe(false);
  });
});
