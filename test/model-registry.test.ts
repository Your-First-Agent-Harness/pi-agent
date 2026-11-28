import { describe, expect, it } from "vitest";
import {
  FAUX_MODEL_REF,
  createBuiltinCatalog,
  createFauxModel,
  createRegistryWithBuiltins,
} from "../src/ai/catalog.ts";
import { type Model, formatModelRef, modelKey, parseModelRef } from "../src/ai/model.ts";
import { ModelRegistry, ModelRegistryError } from "../src/ai/registry.ts";
import { DEFAULT_CONFIG } from "../src/core/config.ts";

function sampleModel(overrides: Partial<Model> = {}): Model {
  return {
    id: "test-1",
    name: "Test Model",
    api: "openai-completions",
    provider: "openai",
    baseUrl: "https://api.openai.com/v1",
    reasoning: false,
    input: ["text"],
    cost: { input: 0.15, output: 0.6 },
    contextWindow: 128_000,
    maxTokens: 4_096,
    ...overrides,
  };
}

describe("parseModelRef / formatModelRef", () => {
  it("round-trips a provider/model-id ref", () => {
    const ref = parseModelRef("openai/gpt-4o-mini");
    expect(ref).toEqual({ provider: "openai", modelId: "gpt-4o-mini" });
    expect(formatModelRef(ref)).toBe("openai/gpt-4o-mini");
  });

  it.each(["", "no-slash", "/missing-provider", "missing-id/", "a/b/c"])("rejects malformed ref %j", (value) => {
    expect(() => parseModelRef(value)).toThrow(/Invalid model ref/);
  });
});

describe("ModelRegistry", () => {
  it("registers a model and looks it up by provider and id", () => {
    const registry = new ModelRegistry();
    registry.register(sampleModel());

    expect(registry.size).toBe(1);
    expect(registry.getModel("openai", "test-1")?.name).toBe("Test Model");
    expect(registry.resolve("openai/test-1")?.api).toBe("openai-completions");
  });

  it("rejects duplicate registration instead of silently overwriting", () => {
    const registry = new ModelRegistry();
    registry.register(sampleModel());

    expect(() => registry.register(sampleModel({ name: "Impostor" }))).toThrow(ModelRegistryError);
    expect(registry.getModel("openai", "test-1")?.name).toBe("Test Model");
  });

  it("returns undefined for unknown models", () => {
    const registry = new ModelRegistry();
    expect(registry.getModel("openai", "nope")).toBeUndefined();
    expect(registry.resolve("openai/nope")).toBeUndefined();
  });

  it("lists all models and filters by provider in registration order", () => {
    const registry = new ModelRegistry();
    registry.register(sampleModel());
    registry.register(sampleModel({ provider: "deepseek", id: "deepseek-chat", name: "DeepSeek" }));
    registry.register(sampleModel({ id: "test-2", name: "Second OpenAI" }));

    expect(registry.list().map((model) => model.id)).toEqual(["test-1", "deepseek-chat", "test-2"]);
    expect(registry.list("openai").map((model) => model.id)).toEqual(["test-1", "test-2"]);
  });

  it("defends its state against external mutation of registered objects", () => {
    const registry = new ModelRegistry();
    const model = sampleModel();
    registry.register(model);
    model.name = "mutated";
    model.cost.input = 999;

    const stored = registry.getModel("openai", "test-1");
    expect(stored?.name).toBe("Test Model");
    expect(stored?.cost.input).toBe(0.15);
  });

  it("requireResolve throws with the registered model list for unknown refs", () => {
    const registry = createRegistryWithBuiltins();
    expect(() => registry.requireResolve("openai/nope")).toThrow(/faux\/faux-1/);
    expect(registry.requireResolve(FAUX_MODEL_REF).id).toBe("faux-1");
  });

  it("resolves the model selected by config provider/model strings", () => {
    const registry = new ModelRegistry();
    registry.register(
      sampleModel({ id: DEFAULT_CONFIG.model, provider: DEFAULT_CONFIG.provider }),
    );

    const ref = modelKey(DEFAULT_CONFIG.provider, DEFAULT_CONFIG.model);
    expect(registry.resolve(ref)?.id).toBe(DEFAULT_CONFIG.model);
  });
});

describe("builtin catalog", () => {
  it("ships the offline faux model with zero cost and a non-routable base URL", () => {
    const catalog = createBuiltinCatalog();
    expect(catalog).toHaveLength(1);

    const faux = createFauxModel();
    expect(faux).toMatchObject({
      id: "faux-1",
      api: "faux",
      provider: "faux",
      baseUrl: "http://localhost:0",
    });
    expect(faux.cost.input).toBe(0);
    expect(faux.contextWindow).toBeGreaterThan(0);
  });

  it("pre-registers the catalog without duplicates", () => {
    const registry = createRegistryWithBuiltins();
    expect(registry.size).toBe(1);
    expect(() => registry.register(createFauxModel())).toThrow(ModelRegistryError);
  });
});
