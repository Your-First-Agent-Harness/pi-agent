import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { SlashCommandRegistry, BUILTIN_COMMANDS, runJsonEventMode, runPrintMode } from "../src/cli/index.ts";
import { ExtensionManager } from "../src/extensions/index.ts";
import { runEvals, assertEvalResults } from "../src/evals/index.ts";

const temp = await mkdtemp(join(tmpdir(), "pi-final-"));
try {
  const output = { text: "", write(value: string): void { this.text += value; } };
  const runtime = { prompt: async (text: string) => `faux:${text}` };
  if ((await runPrintMode(runtime, output, ["hello"])) !== 0 || !output.text.includes("faux:hello")) throw new Error("print mode failed");
  output.text = ""; if ((await runJsonEventMode(runtime, output, ["hello"])) !== 0 || !output.text.includes('"type":"done"')) throw new Error("json-event mode failed");
  const commands = new SlashCommandRegistry(); for (const command of BUILTIN_COMMANDS) commands.register(command); if (!(await commands.dispatch("/help", { output: () => {} }))) throw new Error("slash command failed");
  const entry = join(temp, "ext.mjs"); await (await import("node:fs/promises")).writeFile(entry, `export default { name: "final", version: "1", activate(api) { api.registerTool({ name: "final", description: "final", async execute() { return "ok"; } }); } };`);
  const manager = new ExtensionManager({ projectDir: temp }); await manager.load([{ name: "final", version: "1", entry, path: join(temp, "final.json") }]); if (manager.registeredTools.length !== 1) throw new Error("extension failed"); await manager.unload();
  const results = await runEvals([{ name: "faux-eval", run: async () => ({ ok: true }) }], join(temp, ".eval")); assertEvalResults(results);
  console.log("✓ CLI modes, slash commands, extension and eval paths");
  console.log("✓ protocol path covered by D88 G4 acceptance");
  console.log("v1.0.0 final acceptance passed");
} finally { await rm(temp, { recursive: true, force: true }); }
