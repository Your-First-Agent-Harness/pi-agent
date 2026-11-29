import { readdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { ExtensionApi, ExtensionCommand, ExtensionContext, ExtensionEvent, ExtensionListener, ExtensionTool, PiExtension } from "./types.ts";

export interface ExtensionManifest { name: string; version: string; entry: string; path: string; }
export interface ExtensionManagerOptions { projectDir: string; mode?: ExtensionContext["mode"]; log?: (message: string) => void; confirm?: (message: string) => Promise<boolean>; select?: (message: string, options: readonly string[]) => Promise<string | undefined>; notify?: (message: string) => void; appendEntry?: (entry: Record<string, unknown>) => Promise<void>; }

export class ExtensionManager {
  private readonly tools = new Map<string, ExtensionTool>();
  private readonly commands = new Map<string, ExtensionCommand>();
  private readonly listeners = new Map<ExtensionEvent, Set<ExtensionListener>>();
  private active: Array<{ extension: PiExtension; manifest: ExtensionManifest }> = [];
  private readonly options: ExtensionManagerOptions;
  constructor(options: ExtensionManagerOptions) { this.options = options; }
  get registeredTools(): readonly ExtensionTool[] { return [...this.tools.values()]; }
  get registeredCommands(): readonly ExtensionCommand[] { return [...this.commands.values()]; }
  async discover(directories: readonly string[]): Promise<ExtensionManifest[]> {
    const manifests: ExtensionManifest[] = [];
    for (const directory of directories) {
      let entries: string[];
      try { entries = await readdir(directory); } catch { continue; }
      for (const entry of entries) {
        const path = join(directory, entry); if (!entry.endsWith(".json")) continue;
        try { const parsed = JSON.parse(await readFile(path, "utf8")) as Partial<ExtensionManifest>; if (typeof parsed.name !== "string" || typeof parsed.version !== "string" || typeof parsed.entry !== "string") throw new Error("manifest requires name/version/entry"); manifests.push({ name: parsed.name, version: parsed.version, entry: resolve(directory, parsed.entry), path }); } catch (error) { this.options.log?.(`Skipping invalid extension manifest ${path}: ${error instanceof Error ? error.message : String(error)}`); }
      }
    }
    return manifests;
  }
  async load(manifests: readonly ExtensionManifest[]): Promise<void> {
    for (const manifest of manifests) {
      try {
        const module = await import(manifest.entry) as { default?: PiExtension; extension?: PiExtension };
        const extension = module.default ?? module.extension;
        if (!extension || extension.name !== manifest.name || extension.version !== manifest.version || typeof extension.activate !== "function") throw new Error("entry does not export a matching extension");
        const api = this.createApi();
        await extension.activate(api, { projectDir: this.options.projectDir, mode: this.options.mode ?? "interactive", log: (message) => this.options.log?.(`[${extension.name}] ${message}`) });
        this.active.push({ extension, manifest });
      } catch (error) { this.options.log?.(`Skipping extension ${manifest.name}: ${error instanceof Error ? error.message : String(error)}`); }
    }
  }
  async reload(manifests: readonly ExtensionManifest[]): Promise<void> { await this.unload(); await this.load(manifests); }
  async unload(): Promise<void> { for (const item of [...this.active].reverse()) await item.extension.deactivate?.(); this.active = []; this.tools.clear(); this.commands.clear(); this.listeners.clear(); }
  async emit(event: ExtensionEvent, payload: Record<string, unknown>): Promise<void> { for (const listener of this.listeners.get(event) ?? []) await listener(payload); }
  private createApi(): ExtensionApi {
    return {
      registerTool: (tool) => { if (this.tools.has(tool.name)) throw new Error(`duplicate tool: ${tool.name}`); this.tools.set(tool.name, tool); return () => this.tools.delete(tool.name); },
      registerCommand: (command) => { if (this.commands.has(command.name)) throw new Error(`duplicate command: ${command.name}`); this.commands.set(command.name, command); return () => this.commands.delete(command.name); },
      on: (event, listener) => { let set = this.listeners.get(event); if (!set) { set = new Set(); this.listeners.set(event, set); } set.add(listener); return () => set?.delete(listener); },
      appendEntry: async (entry) => { await this.options.appendEntry?.(entry); },
      ui: { confirm: (message) => this.options.confirm?.(message) ?? Promise.resolve(false), select: (message, options) => this.options.select?.(message, options) ?? Promise.resolve(undefined), notify: (message) => this.options.notify?.(message) },
    };
  }
}
