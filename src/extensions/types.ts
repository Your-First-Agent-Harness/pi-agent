export interface ExtensionContext {
  readonly projectDir: string;
  readonly mode: "interactive" | "print" | "json-event";
  log(message: string): void;
}

export interface ExtensionApi {
  registerTool(tool: ExtensionTool): () => void;
  registerCommand(command: ExtensionCommand): () => void;
  on(event: ExtensionEvent, listener: ExtensionListener): () => void;
  appendEntry(entry: Record<string, unknown>): Promise<void>;
  ui: { confirm(message: string): Promise<boolean>; select(message: string, options: readonly string[]): Promise<string | undefined>; notify(message: string): void };
}

export interface ExtensionTool { name: string; description: string; execute(args: Record<string, unknown>): Promise<string>; }
export interface ExtensionCommand { name: string; description: string; execute(args: readonly string[]): Promise<string>; }
export type ExtensionEvent = "beforeToolCall" | "afterToolCall" | "prompt" | "sessionEnd";
export type ExtensionListener = (payload: Record<string, unknown>) => void | Promise<void>;
export interface PiExtension { name: string; version: string; activate(api: ExtensionApi, context: ExtensionContext): void | Promise<void>; deactivate?(): void | Promise<void>; }
