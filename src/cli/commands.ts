/** D91：slash command 注册、解析与安全分发。 */

export interface SlashCommandContext {
  output(message: string): void;
}

export interface SlashCommand {
  readonly name: string;
  readonly description: string;
  execute(args: readonly string[], context: SlashCommandContext): Promise<void> | void;
}

export interface ParsedSlashCommand {
  name: string;
  args: string[];
}

export function parseSlashCommand(input: string): ParsedSlashCommand | undefined {
  const trimmed = input.trim();
  if (!trimmed.startsWith("/") || trimmed === "/") return undefined;
  const tokens = trimmed.slice(1).match(/(?:[^\s"]+|"(?:\\.|[^"])*")+/g) ?? [];
  const [name, ...args] = tokens;
  if (!name) return undefined;
  return { name: name.toLowerCase(), args: args.map(unquote) };
}

function unquote(value: string): string {
  if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
    return value.slice(1, -1).replace(/\\([\\"])/g, "$1");
  }
  return value;
}

export class SlashCommandRegistry {
  private readonly commands = new Map<string, SlashCommand>();

  register(command: SlashCommand): () => void {
    const name = normalizeName(command.name);
    if (!name) throw new TypeError("Slash command name must not be empty");
    if (this.commands.has(name)) throw new Error(`Slash command already registered: /${name}`);
    const registered = { ...command, name };
    this.commands.set(name, registered);
    return () => { if (this.commands.get(name) === registered) this.commands.delete(name); };
  }

  list(): readonly SlashCommand[] { return [...this.commands.values()].sort((a, b) => a.name.localeCompare(b.name)); }

  async dispatch(input: string, context: SlashCommandContext): Promise<boolean> {
    const parsed = parseSlashCommand(input);
    if (!parsed) return false;
    const command = this.commands.get(parsed.name);
    if (!command) {
      context.output(`Unknown command: /${parsed.name}`);
      return true;
    }
    await command.execute(parsed.args, context);
    return true;
  }
}

function normalizeName(name: string): string {
  return name.trim().replace(/^\//, "").toLowerCase();
}

export const BUILTIN_COMMANDS: readonly SlashCommand[] = [
  { name: "help", description: "List commands", execute: (_args, context) => context.output("/help  List commands\n/quit  Exit\n/new   Start a new turn") },
  { name: "quit", description: "Exit the agent", execute: (_args, context) => context.output("quit") },
  { name: "new", description: "Start a new turn", execute: (_args, context) => context.output("new") },
  { name: "model", description: "Show or select the model", execute: (args, context) => context.output(args[0] ? `model: ${args[0]}` : "model: current") },
];
