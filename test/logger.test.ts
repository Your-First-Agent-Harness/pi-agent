import { describe, expect, it } from "vitest";
import type { LogEntry } from "../src/core/logger.ts";
import { Logger } from "../src/core/logger.ts";

function capture(): { lines: string[]; sink: (line: string) => void } {
  const lines: string[] = [];
  return { lines, sink: (line: string) => lines.push(line) };
}

const fixedClock = (): Date => new Date("2026-11-11T00:00:00.000Z");

describe("Logger", () => {
  it("emits one JSON line per enabled level with structured fields", () => {
    const { lines, sink } = capture();
    const logger = new Logger({ level: "debug", sink, clock: fixedClock });

    logger.info("boot", { model: "faux-1" });

    const entry = JSON.parse(lines[0] ?? "{}") as LogEntry;
    expect(entry).toEqual({
      level: "info",
      msg: "boot",
      time: "2026-11-11T00:00:00.000Z",
      fields: { model: "faux-1" },
    });
  });

  it("filters messages below the configured level", () => {
    const { lines, sink } = capture();
    const logger = new Logger({ level: "warn", sink, clock: fixedClock });

    logger.debug("d");
    logger.info("i");
    logger.warn("w");
    logger.error("e");

    expect(lines).toHaveLength(2);
    expect((JSON.parse(lines[0] ?? "{}") as LogEntry).level).toBe("warn");
    expect((JSON.parse(lines[1] ?? "{}") as LogEntry).level).toBe("error");
  });

  it("setLevel changes filtering for subsequent calls", () => {
    const { lines, sink } = capture();
    const logger = new Logger({ level: "error", sink, clock: fixedClock });

    logger.info("hidden");
    logger.setLevel("info");
    logger.info("visible");

    expect(lines).toHaveLength(1);
    expect((JSON.parse(lines[0] ?? "{}") as LogEntry).msg).toBe("visible");
  });

  it("omits the fields key when no fields are passed", () => {
    const { lines, sink } = capture();
    const logger = new Logger({ sink, clock: fixedClock });

    logger.info("plain");

    const entry = JSON.parse(lines[0] ?? "{}") as Record<string, unknown>;
    expect(entry).not.toHaveProperty("fields");
  });
});
