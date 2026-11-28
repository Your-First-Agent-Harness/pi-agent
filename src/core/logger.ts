/**
 * D3：结构化日志。
 *
 * PI 源码对照：packages/coding-agent/src/core/telemetry.ts、timings.ts
 * 教学版约定：所有输出走 logger，禁止裸 console（eslint no-console 强制）。
 * 日志写到 stderr，stdout 预留给将来的 print/json 模式内容输出。
 */

import type { LogLevel } from "./config.ts";

export interface LogEntry {
  level: LogLevel;
  msg: string;
  time: string;
  fields?: Record<string, unknown>;
}

export type LogSink = (line: string) => void;
export type Clock = () => Date;

const LEVEL_WEIGHT: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

export interface LoggerOptions {
  level?: LogLevel;
  sink?: LogSink;
  clock?: Clock;
}

export class Logger {
  private level: LogLevel;
  private readonly sink: LogSink;
  private readonly clock: Clock;

  constructor(options: LoggerOptions = {}) {
    this.level = options.level ?? "info";
    this.sink = options.sink ?? ((line: string) => process.stderr.write(`${line}\n`));
    this.clock = options.clock ?? (() => new Date());
  }

  setLevel(level: LogLevel): void {
    this.level = level;
  }

  debug(msg: string, fields?: Record<string, unknown>): void {
    this.log("debug", msg, fields);
  }

  info(msg: string, fields?: Record<string, unknown>): void {
    this.log("info", msg, fields);
  }

  warn(msg: string, fields?: Record<string, unknown>): void {
    this.log("warn", msg, fields);
  }

  error(msg: string, fields?: Record<string, unknown>): void {
    this.log("error", msg, fields);
  }

  private log(level: LogLevel, msg: string, fields?: Record<string, unknown>): void {
    if (LEVEL_WEIGHT[level] < LEVEL_WEIGHT[this.level]) {
      return;
    }
    const entry: LogEntry = {
      level,
      msg,
      time: this.clock().toISOString(),
      ...(fields ? { fields } : {}),
    };
    this.sink(JSON.stringify(entry));
  }
}
