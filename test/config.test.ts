import { describe, expect, it } from "vitest";
import { DEFAULT_CONFIG, loadConfig, redactConfig } from "../src/core/config.ts";

describe("loadConfig", () => {
  it("returns built-in defaults when env is empty", () => {
    expect(loadConfig({})).toEqual(DEFAULT_CONFIG);
  });

  it("overrides supported values from PI_ prefixed env vars", () => {
    const config = loadConfig({
      PI_MODEL_API_KEY: "sk-test",
      PI_MODEL_NAME: "deepseek-chat",
      PI_MODEL_BASE_URL: "https://api.deepseek.com/v1",
      PI_LOG_LEVEL: "debug",
      PI_CONTEXT_WINDOW_TOKENS: "64000",
      PI_RESERVE_TOKENS: "8192",
    });

    expect(config.apiKey).toBe("sk-test");
    expect(config.model).toBe("deepseek-chat");
    expect(config.baseUrl).toBe("https://api.deepseek.com/v1");
    expect(config.logLevel).toBe("debug");
    expect(config.contextWindowTokens).toBe(64_000);
    expect(config.reserveTokens).toBe(8_192);
  });

  it("falls back to defaults for malformed values", () => {
    const config = loadConfig({
      PI_LOG_LEVEL: "verbose",
      PI_CONTEXT_WINDOW_TOKENS: "not-a-number",
      PI_RESERVE_TOKENS: "-5",
    });

    expect(config.logLevel).toBe(DEFAULT_CONFIG.logLevel);
    expect(config.contextWindowTokens).toBe(DEFAULT_CONFIG.contextWindowTokens);
    expect(config.reserveTokens).toBe(DEFAULT_CONFIG.reserveTokens);
  });
});

describe("redactConfig", () => {
  it("masks a present api key and keeps other fields", () => {
    const redacted = redactConfig({ ...DEFAULT_CONFIG, apiKey: "sk-secret" });

    expect(redacted.apiKey).toBe("***redacted***");
    expect(redacted.model).toBe(DEFAULT_CONFIG.model);
  });

  it("renders empty string when api key is absent", () => {
    expect(redactConfig(DEFAULT_CONFIG).apiKey).toBe("");
  });
});
