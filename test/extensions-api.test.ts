import { describe, expect, it } from "vitest";
import { ExtensionHost } from "../src/extensions/index.ts";

describe("D93 extension API", () => {
  it("registers tools and commands with duplicate protection", () => {
    const host = new ExtensionHost(); const api = host.api();
    const remove = api.registerTool({ name: "todo", description: "todo", execute: async () => "ok" });
    api.registerCommand({ name: "hello", description: "hello", execute: async () => "hi" });
    expect(host.tools.has("todo")).toBe(true); expect(() => api.registerTool({ name: "todo", description: "dup", execute: async () => "" })).toThrow(/duplicate/); remove(); expect(host.tools.has("todo")).toBe(false);
  });
  it("isolates lifecycle listeners and exposes persistence/UI seams", async () => {
    const entries: Record<string, unknown>[] = []; const notifications: string[] = []; const host = new ExtensionHost({ appendEntry: async (entry) => { entries.push(entry); }, notify: (message) => notifications.push(message) }); const api = host.api(); const seen: string[] = [];
    api.on("beforeToolCall", async (payload) => { seen.push(String(payload.name)); }); await api.appendEntry({ type: "todo", text: "x" }); api.ui.notify("saved"); await host.emit("beforeToolCall", { name: "write" });
    expect(entries).toEqual([{ type: "todo", text: "x" }]); expect(notifications).toEqual(["saved"]); expect(seen).toEqual(["write"]); host.clear(); expect(host.tools.size).toBe(0);
  });
});
