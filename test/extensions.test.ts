import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, describe, expect, it } from "vitest";
import { ExtensionManager } from "../src/extensions/index.ts";
const roots: string[] = [];
async function root(): Promise<string> { const path = await mkdtemp(join(tmpdir(), "pi-ext-")); roots.push(path); return path; }
afterEach(async () => { await Promise.all(roots.splice(0).map((path) => rm(path, { recursive: true, force: true }))); });

describe("D92 extension manager", () => {
  it("discovers manifests and isolates invalid extensions", async () => {
    const path = await root(); const dir = join(path, "extensions"); await mkdir(dir); await writeFile(join(dir, "good.json"), JSON.stringify({ name: "good", version: "1.0.0", entry: "good.mjs" })); await writeFile(join(dir, "bad.json"), "not-json");
    const logs: string[] = []; const manager = new ExtensionManager({ projectDir: path, log: (message) => logs.push(message) });
    const manifests = await manager.discover([dir]); expect(manifests).toHaveLength(1); expect(manifests[0]?.name).toBe("good"); expect(logs.join(" ")).toContain("bad.json");
  });
  it("loads tools/commands/events and cleans them on reload", async () => {
    const path = await root(); const entry = join(path, "extension.mjs");
    await writeFile(entry, `export default { name: "demo", version: "1.0.0", activate(api) { api.registerTool({ name: "todo", description: "todo", async execute() { return "ok"; } }); api.registerCommand({ name: "hello", description: "hello", async execute() { return "hi"; } }); api.on("prompt", async () => {}); }, async deactivate() {} };`);
    const manifest = { name: "demo", version: "1.0.0", entry, path: join(path, "demo.json") }; const manager = new ExtensionManager({ projectDir: path });
    await manager.load([manifest]); expect(manager.registeredTools.map((tool) => tool.name)).toEqual(["todo"]); expect(manager.registeredCommands.map((command) => command.name)).toEqual(["hello"]); await manager.emit("prompt", {}); await manager.reload([manifest]); expect(manager.registeredTools).toHaveLength(1); await manager.unload(); expect(manager.registeredTools).toHaveLength(0);
  });
  it("skips a bad module without taking down other extensions", async () => {
    const path = await root(); const good = join(path, "good.mjs"); await writeFile(good, `export default { name: "good", version: "1", activate(api) { api.registerTool({ name: "safe", description: "safe", async execute() { return "ok"; } }); } };`);
    const manager = new ExtensionManager({ projectDir: path }); await manager.load([{ name: "bad", version: "1", entry: join(path, "missing.mjs"), path: "bad.json" }, { name: "good", version: "1", entry: good, path: "good.json" }]); expect(manager.registeredTools.map((tool) => tool.name)).toEqual(["safe"]);
  });
});
