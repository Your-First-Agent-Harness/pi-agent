import { describe, expect, it } from "vitest";
import { BUILTIN_COMMANDS, SlashCommandRegistry, parseSlashCommand } from "../src/cli/commands.ts";
import { runInteractiveMode, runJsonEventMode, runPrintMode } from "../src/cli/modes.ts";

class Output { readonly chunks: string[] = []; write(text: string): void { this.chunks.push(text); } get text(): string { return this.chunks.join(""); } }
class Runtime { async prompt(text: string): Promise<string> { return `answer:${text}`; } }
async function* lines(values: readonly string[]): AsyncGenerator<string> { for (const value of values) yield value; }

describe("D91 slash commands", () => {
  it("parses quoted arguments and normalizes names", () => { expect(parseSlashCommand('/model "faux/demo"')).toEqual({ name: "model", args: ["faux/demo"] }); expect(parseSlashCommand("hello")).toBeUndefined(); });
  it("dispatches builtins and reports unknown commands without throwing", async () => {
    const registry = new SlashCommandRegistry();
    for (const command of BUILTIN_COMMANDS) registry.register(command);
    const output = new Output();
    const context = { output: (message: string) => output.write(`${message}\n`) };
    await expect(registry.dispatch("/unknown", context)).resolves.toBe(true);
    await registry.dispatch("/help", context);
    expect(output.text).toContain("/quit"); expect(output.text).toContain("Unknown command");
  });
  it("rejects duplicate command names and supports unregister", () => {
    const registry = new SlashCommandRegistry(); const command = { name: "x", description: "x", execute: () => {} };
    const remove = registry.register(command); expect(() => registry.register(command)).toThrow(/already registered/); remove(); expect(registry.list()).toEqual([]);
  });
});

describe("D91 modes", () => {
  it("uses the same runtime for print mode", async () => { const output = new Output(); await expect(runPrintMode(new Runtime(), output, ["hi"])).resolves.toBe(0); expect(output.text).toBe("answer:hi\n"); });
  it("emits one JSON object per event in json-event mode", async () => { const output = new Output(); await runJsonEventMode(new Runtime(), output, ["hi"]); const events = output.text.trim().split("\n").map((line) => JSON.parse(line) as { type: string }); expect(events.map((event) => event.type)).toEqual(["input", "assistant", "done"]); });
  it("routes slash commands and prompts in interactive mode", async () => { const output = new Output(); const registry = new SlashCommandRegistry(); registry.register(BUILTIN_COMMANDS[0]!); await runInteractiveMode(new Runtime(), output, lines(["/help", "hello"]), registry); expect(output.text).toContain("/quit"); expect(output.text).toContain("answer:hello"); });
  it("turns runtime errors into nonzero output instead of crashing", async () => { const output = new Output(); const runtime = { prompt: async () => { throw new Error("boom"); } }; await expect(runPrintMode(runtime, output, ["x"])).resolves.toBe(1); expect(output.text).toContain("boom"); });
});
