import { mkdtemp, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { ExtensionManager } from "../src/extensions/index.ts";

const root = await mkdtemp(join(tmpdir(), "pi-ext-demo-"));
const entry = join(root, "todo.mjs");
await writeFile(entry, `export default { name: "todo", version: "1", activate(api) { api.registerTool({ name: "todo", description: "todo list", async execute(args) { return String(args.text ?? "done"); } }); api.registerCommand({ name: "todo", description: "todo command", async execute(args) { return args.join(" "); } }); } };`);
const manager = new ExtensionManager({ projectDir: root, log: (message) => console.log(message) });
const manifest = { name: "todo", version: "1", entry, path: join(root, "todo.json") };
await manager.load([manifest]);
console.log(`loaded tools: ${manager.registeredTools.map((tool) => tool.name).join(", ")}`);
await manager.reload([manifest]);
console.log(`after reload: ${manager.registeredCommands.map((command) => command.name).join(", ")}`);
await manager.unload();
