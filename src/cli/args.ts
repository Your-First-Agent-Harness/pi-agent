/** D90：最小但可审计的 CLI 参数解析。 */

export type CliMode = "interactive" | "print" | "json-event";

export interface CliArgs {
  help: boolean;
  version: boolean;
  mode: CliMode;
  provider?: string;
  model?: string;
  apiKey?: string;
  configDir?: string;
  projectDir?: string;
  approve: boolean;
  noTools: boolean;
  verbose: boolean;
  messages: string[];
  diagnostics: Array<{ type: "error" | "warning"; message: string }>;
}

function valueAfter(argv: readonly string[], index: number, name: string, diagnostics: CliArgs["diagnostics"]): string | undefined {
  const value = argv[index + 1];
  if (value === undefined || value.startsWith("-")) {
    diagnostics.push({ type: "error", message: `${name} requires a value` });
    return undefined;
  }
  return value;
}

export function parseArgs(argv: readonly string[]): CliArgs {
  const result: CliArgs = {
    help: false,
    version: false,
    mode: "interactive",
    approve: false,
    noTools: false,
    verbose: false,
    messages: [],
    diagnostics: [],
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === undefined) continue;
    switch (arg) {
      case "--help": case "-h": result.help = true; break;
      case "--version": case "-v": result.version = true; break;
      case "--approve": case "-a": result.approve = true; break;
      case "--no-tools": result.noTools = true; break;
      case "--verbose": result.verbose = true; break;
      case "--print": result.mode = "print"; break;
      case "--json": result.mode = "json-event"; break;
      case "--mode": {
        const value = valueAfter(argv, index, "--mode", result.diagnostics);
        if (value !== undefined) {
          index += 1;
          if (value === "interactive" || value === "print" || value === "json-event") result.mode = value;
          else result.diagnostics.push({ type: "error", message: `Invalid mode "${value}"` });
        }
        break;
      }
      case "--provider": case "--model": case "--api-key": case "--config-dir": case "--project-dir": {
        const value = valueAfter(argv, index, arg, result.diagnostics);
        if (value !== undefined) {
          index += 1;
          if (arg === "--provider") result.provider = value;
          if (arg === "--model") result.model = value;
          if (arg === "--api-key") result.apiKey = value;
          if (arg === "--config-dir") result.configDir = value;
          if (arg === "--project-dir") result.projectDir = value;
        }
        break;
      }
      default:
        if (arg.startsWith("-")) result.diagnostics.push({ type: "error", message: `Unknown option: ${arg}` });
        else result.messages.push(arg);
    }
  }
  return result;
}

export function formatHelp(): string {
  return [
    "pi-agent - a PI-style coding agent",
    "",
    "Usage: pi-agent [options] [message...]",
    "",
    "Options:",
    "  -h, --help                 Show this help",
    "  -v, --version              Show version",
    "  --mode <interactive|print|json-event>",
    "  --provider <name>          Override provider",
    "  --model <id>               Override model",
    "  --api-key <key>            Override API key",
    "  --config-dir <path>        User settings directory",
    "  --project-dir <path>       Project settings directory",
    "  -a, --approve              Trust the project for this invocation",
    "  --no-tools                 Disable tool execution",
    "  --verbose                  Enable diagnostic output",
  ].join("\n");
}
