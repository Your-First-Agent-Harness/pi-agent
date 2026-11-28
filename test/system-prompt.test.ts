import { describe, expect, it } from "vitest";
import {
  TemplateError,
  assembleSystemPrompt,
  extractTemplateVariables,
  prepareTurn,
  renderSkillSection,
  renderTemplate,
  renderToolSection,
  type SystemPromptAssembly,
} from "../src/context/index.ts";
import { PhaseMachine } from "../src/harness/phase.ts";
import type { AgentTool } from "../src/agent/types.ts";
import type { Skill } from "../src/context/skills.ts";

const tools: AgentTool[] = [
  { name: "read", description: "reads a file", execute: async () => "" },
  { name: "bash", description: "runs a shell command", execute: async () => "" },
];

const skills: Skill[] = [
  {
    name: "review",
    description: "review skill",
    content: "REVIEW-BODY",
    filePath: "/skills/review/SKILL.md",
    disableModelInvocation: false,
    source: "project",
  },
  {
    name: "manual-only",
    description: "ui only",
    content: "HIDDEN",
    filePath: "/skills/manual-only/SKILL.md",
    disableModelInvocation: true,
    source: "project",
  },
];

const baseAssembly: SystemPromptAssembly = {
  basePrompt: "You are {{agentName}} working in {{cwd}}.",
  variables: { agentName: "pi-agent", cwd: "/work" },
  tools,
  skills,
};

describe("template variables (D72)", () => {
  it("substitutes {{variables}} including padded whitespace", () => {
    expect(renderTemplate("hello {{ name }}", { name: "world" })).toBe("hello world");
    expect(renderTemplate("static text", {})).toBe("static text");
  });

  it("reports every missing variable in one structured error", () => {
    try {
      renderTemplate("{{a}} {{b}} {{a}}", { a: "x" });
      throw new Error("expected TemplateError");
    } catch (error) {
      expect(error).toBeInstanceOf(TemplateError);
      const templateError = error as TemplateError;
      expect(templateError.code).toBe("missing_variable");
      expect(templateError.missing).toEqual(["b"]);
      expect(templateError.message).toContain("b");
    }
  });

  it("extracts variables in first-seen order without duplicates", () => {
    expect(extractTemplateVariables("{{x}} {{y}} {{x}}")).toEqual(["x", "y"]);
    expect(extractTemplateVariables("no variables")).toEqual([]);
  });
});

describe("section rendering (D72)", () => {
  it("injects the tool section only when tools exist", () => {
    expect(renderToolSection([])).toBe("");
    const section = renderToolSection(tools);
    expect(section).toContain("## Available tools");
    expect(section).toContain("- read: reads a file");
    expect(section).toContain("- bash: runs a shell command");
  });

  it("excludes skills marked disableModelInvocation", () => {
    expect(renderSkillSection([])).toBe("");
    const section = renderSkillSection(skills);
    expect(section).toContain("REVIEW-BODY");
    expect(section).not.toContain("HIDDEN");
    expect(section).toContain("## Skills");
  });
});

describe("system prompt assembly (D72)", () => {
  it("assembles base, skills and tools in fixed order by default", async () => {
    const prompt = await assembleSystemPrompt(baseAssembly);
    const baseAt = prompt.indexOf("You are pi-agent working in /work.");
    const skillsAt = prompt.indexOf("## Skills");
    const toolsAt = prompt.indexOf("## Available tools");
    expect(baseAt).toBe(0);
    expect(skillsAt).toBeGreaterThan(baseAt);
    expect(toolsAt).toBeGreaterThan(skillsAt);
    expect(prompt).not.toContain("{{");
  });

  it("omits empty sections without leaving blank headers", async () => {
    const prompt = await assembleSystemPrompt({
      basePrompt: "minimal",
      tools: [],
      skills: [],
    });
    expect(prompt).toBe("minimal");
  });

  it("lets the provider callback wrap or replace the default prompt", async () => {
    const prompt = await assembleSystemPrompt({
      ...baseAssembly,
      provider: (input) => `[provider wrap]\n${input.defaultPrompt}`,
    });
    expect(prompt.startsWith("[provider wrap]")).toBe(true);
    expect(prompt).toContain("You are pi-agent");
  });

  it("supports async providers", async () => {
    const prompt = await assembleSystemPrompt({
      ...baseAssembly,
      provider: async (input) => `async:${input.renderedBase.length}`,
    });
    expect(prompt.startsWith("async:")).toBe(true);
  });
});

describe("turn-begin failure semantics (D72)", () => {
  it("resets to idle when the template misses variables", async () => {
    const phase = new PhaseMachine();
    await expect(
      prepareTurn(phase, { ...baseAssembly, variables: { agentName: "pi-agent" } }),
    ).rejects.toBeInstanceOf(TemplateError);
    expect(phase.isIdle).toBe(true);
  });

  it("resets to idle when the provider throws before turn work starts", async () => {
    const phase = new PhaseMachine();
    await expect(
      prepareTurn(phase, {
        ...baseAssembly,
        provider: () => {
          throw new Error("provider boom");
        },
      }),
    ).rejects.toThrow("provider boom");
    expect(phase.isIdle).toBe(true);
  });

  it("returns to idle after a successful prepare as well", async () => {
    const phase = new PhaseMachine();
    const prompt = await prepareTurn(phase, baseAssembly);
    expect(prompt).toContain("pi-agent");
    expect(phase.isIdle).toBe(true);
  });

  it("refuses to prepare while another phase is active", async () => {
    const phase = new PhaseMachine();
    const finish = phase.begin("retry");
    await expect(prepareTurn(phase, baseAssembly)).rejects.toThrow(/busy/);
    expect(phase.phase).toBe("retry");
    finish();
    expect(phase.isIdle).toBe(true);
  });
});
