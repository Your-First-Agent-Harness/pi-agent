/** D91：interactive、print、json-event 共用一个输入/事件核心。 */

export type ModeEvent =
  | { type: "input"; text: string }
  | { type: "assistant"; text: string }
  | { type: "error"; message: string }
  | { type: "done" };

export interface ModeRuntime {
  prompt(text: string): Promise<string>;
}

export interface ModeOutput {
  write(text: string): void;
  output?(message: string): void;
}

export async function runPrintMode(runtime: ModeRuntime, output: ModeOutput, messages: readonly string[]): Promise<number> {
  try {
    let answer = "";
    for (const message of messages) answer = await runtime.prompt(message);
    output.write(answer.length > 0 ? `${answer}\n` : "");
    return 0;
  } catch (error) {
    output.write(`${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}

export async function runJsonEventMode(runtime: ModeRuntime, output: ModeOutput, messages: readonly string[]): Promise<number> {
  try {
    for (const message of messages) {
      writeEvent(output, { type: "input", text: message });
      const answer = await runtime.prompt(message);
      writeEvent(output, { type: "assistant", text: answer });
    }
    writeEvent(output, { type: "done" });
    return 0;
  } catch (error) {
    writeEvent(output, { type: "error", message: error instanceof Error ? error.message : String(error) });
    return 1;
  }
}

export async function runInteractiveMode(runtime: ModeRuntime, output: ModeOutput, lines: AsyncIterable<string>, commands: { dispatch(input: string, context: { output(message: string): void }): Promise<boolean> }): Promise<number> {
  try {
    for await (const line of lines) {
      if (await commands.dispatch(line, { output: (message) => output.write(`${message}\n`) })) continue;
      if (line.trim().length > 0) output.write(`${await runtime.prompt(line)}\n`);
    }
    return 0;
  } catch (error) {
    output.write(`${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}

function writeEvent(output: ModeOutput, event: ModeEvent): void {
  output.write(`${JSON.stringify(event)}\n`);
}
