import { describe, expect, it } from "vitest";
import { ToolRegistry, type ActiveToolsChange } from "../src/harness/tool-registry.ts";
import { HarnessError } from "../src/harness/phase.ts";
import type { AgentTool } from "../src/agent/types.ts";

function tool(name: string): AgentTool {
  return { name, description: `${name} tool`, async execute() { return name; } };
}

function fakeClock(): { clock: () => number; tick: (ms: number) => void } {
  let now = 5000;
  return { clock: () => now, tick: (ms) => { now += ms; } };
}

describe("ToolRegistry active tools (D48)", () => {
  it("activates every registered tool by default and resolves on demand", () => {
    const registry = new ToolRegistry({ tools: [tool("read"), tool("write")] });
    expect(registry.toolNames).toEqual(["read", "write"]);
    expect(registry.activeToolNames).toEqual(["read", "write"]);
    expect(registry.getActiveTools().map((entry) => entry.name)).toEqual(["read", "write"]);
  });

  it("rejects duplicate registration and unknown/duplicate active names without mutating state", () => {
    expect(
      () => new ToolRegistry({ tools: [tool("read"), tool("read")] }),
    ).toThrow(HarnessError);

    const registry = new ToolRegistry({
      tools: [tool("read"), tool("write")],
      activeToolNames: ["read"],
    });

    try {
      registry.setActiveTools(["nope"]);
      throw new Error("should not reach");
    } catch (error) {
      expect(error).toBeInstanceOf(HarnessError);
      expect((error as HarnessError).code).toBe("invalid_argument");
      expect((error as HarnessError).message).toContain("read, write");
    }
    expect(registry.activeToolNames).toEqual(["read"]); // 失败不改状态

    expect(() => registry.setActiveTools(["read", "read"])).toThrow(/Duplicate/);
    expect(registry.activeToolNames).toEqual(["read"]);
  });

  it("setActiveTools records a durable change entry with previous and next names", () => {
    const { clock, tick } = fakeClock();
    const registry = new ToolRegistry({
      tools: [tool("read"), tool("write"), tool("bash")],
      clock,
    });

    tick(25);
    registry.setActiveTools(["read", "bash"]);
    tick(10);
    registry.setActiveTools(["write"]);

    expect(registry.changes).toEqual<ActiveToolsChange[]>([
      {
        type: "active_tools_change",
        activeToolNames: ["read", "bash"],
        previousToolNames: ["read", "write", "bash"],
        at: 5025,
      },
      {
        type: "active_tools_change",
        activeToolNames: ["write"],
        previousToolNames: ["read", "bash"],
        at: 5035,
      },
    ]);
    // 流水是防御拷贝
    registry.changes[0]!.activeToolNames.push("tampered");
    expect(registry.changes[0]!.activeToolNames).toEqual(["read", "bash"]);
  });

  it("setTools validates the new registry before touching existing state", () => {
    const registry = new ToolRegistry({
      tools: [tool("read"), tool("write")],
      activeToolNames: ["read"],
    });

    // 新注册表里有重名
    expect(() => registry.setTools([tool("read"), tool("read")])).toThrow(/Duplicate/);
    expect(registry.toolNames).toEqual(["read", "write"]);

    // 沿用的旧白名单在新注册表中不可解析
    expect(() => registry.setTools([tool("bash")])).toThrow(/Unknown tool/);
    expect(registry.toolNames).toEqual(["read", "write"]);

    registry.setTools([tool("read"), tool("bash")], ["bash"]);
    expect(registry.activeToolNames).toEqual(["bash"]);
    expect(registry.getActiveTools().map((entry) => entry.name)).toEqual(["bash"]);
  });

  it("isolates per-session registries and freezes resolved tools against later changes", () => {
    const sessionA = new ToolRegistry({
      tools: [tool("read"), tool("write"), tool("bash")],
      activeToolNames: ["read"],
    });
    const sessionB = new ToolRegistry({
      tools: [tool("read"), tool("write")],
      activeToolNames: ["read", "write"],
    });

    const resolvedA = sessionA.getActiveTools();
    sessionA.setActiveTools(["bash"]);
    // 已解析出的数组不受后续白名单变更影响
    expect(resolvedA.map((entry) => entry.name)).toEqual(["read"]);
    expect(sessionA.getActiveTools().map((entry) => entry.name)).toEqual(["bash"]);
    // 两个会话互不干扰
    expect(sessionB.activeToolNames).toEqual(["read", "write"]);
    expect(sessionA.changes).toHaveLength(1);
    expect(sessionB.changes).toHaveLength(0);
  });
});
