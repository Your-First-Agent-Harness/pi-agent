import type { ExtensionApi, ExtensionCommand, ExtensionEvent, ExtensionListener, ExtensionTool } from "./types.ts";
import type { SlashCommandRegistry } from "../cli/commands.ts";

export interface ExtensionHostOptions { commands?: SlashCommandRegistry; appendEntry?: (entry: Record<string, unknown>) => Promise<void>; confirm?: (message: string) => Promise<boolean>; select?: (message: string, options: readonly string[]) => Promise<string | undefined>; notify?: (message: string) => void; }

export class ExtensionHost {
  readonly tools = new Map<string, ExtensionTool>();
  readonly commands = new Map<string, ExtensionCommand>();
  private readonly listeners = new Map<ExtensionEvent, Set<ExtensionListener>>();
  constructor(private readonly options: ExtensionHostOptions = {}) {}
  api(): ExtensionApi {
    return {
      registerTool: (tool) => this.register(this.tools, tool.name, tool),
      registerCommand: (command) => this.register(this.commands, command.name, command),
      on: (event, listener) => { let set = this.listeners.get(event); if (!set) { set = new Set(); this.listeners.set(event, set); } set.add(listener); return () => set?.delete(listener); },
      appendEntry: async (entry) => { await this.options.appendEntry?.(entry); },
      ui: { confirm: (message) => this.options.confirm?.(message) ?? Promise.resolve(false), select: (message, options) => this.options.select?.(message, options) ?? Promise.resolve(undefined), notify: (message) => this.options.notify?.(message) },
    };
  }
  async emit(event: ExtensionEvent, payload: Record<string, unknown>): Promise<void> { for (const listener of this.listeners.get(event) ?? []) await listener(payload); }
  clear(): void { this.tools.clear(); this.commands.clear(); this.listeners.clear(); }
  private register<T>(map: Map<string, T>, name: string, value: T): () => void { if (map.has(name)) throw new Error(`duplicate extension registration: ${name}`); map.set(name, value); return () => map.delete(name); }
}
