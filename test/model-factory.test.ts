import { describe, expect, it } from "vitest";
import { DEFAULT_CONFIG } from "../src/core/config.ts";
import { createConfigModel, resolveDemoConfig } from "../src/ai/model-factory.ts";

describe("createConfigModel", () => {
  it("maps config fields onto an OpenAI-compatible Model", () => {
    const model = createConfigModel(DEFAULT_CONFIG);
    expect(model).toMatchObject({
      id: DEFAULT_CONFIG.model,
      api: "openai-completions",
      provider: DEFAULT_CONFIG.provider,
      baseUrl: DEFAULT_CONFIG.baseUrl,
      contextWindow: DEFAULT_CONFIG.contextWindowTokens,
    });
    expect(model.input).toEqual(["text"]);
  });
});

describe("resolveDemoConfig", () => {
  it("returns null when no API key is present so demos skip safely", () => {
    expect(resolveDemoConfig({})).toBeNull();
    expect(resolveDemoConfig({ PI_MODEL_API_KEY: "" })).toBeNull();
  });

  it("reads key with documented defaults and env overrides", () => {
    expect(resolveDemoConfig({ PI_MODEL_API_KEY: "sk-x" })).toEqual({
      apiKey: "sk-x",
      model: "gpt-4o-mini",
      baseUrl: "https://api.openai.com/v1",
    });
    expect(
      resolveDemoConfig({
        PI_MODEL_API_KEY: "sk-y",
        PI_MODEL_NAME: "deepseek-chat",
        PI_MODEL_BASE_URL: "https://api.deepseek.com/v1",
      }),
    ).toEqual({
      apiKey: "sk-y",
      model: "deepseek-chat",
      baseUrl: "https://api.deepseek.com/v1",
    });
  });
});
