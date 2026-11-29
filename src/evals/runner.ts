import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

export interface EvalCase { name: string; run(): Promise<Record<string, unknown>>; }
export interface EvalResult { name: string; ok: boolean; output?: Record<string, unknown>; error?: string; }
export async function runEvals(cases: readonly EvalCase[], outputDir: string): Promise<readonly EvalResult[]> {
  await mkdir(outputDir, { recursive: true });
  const results: EvalResult[] = [];
  for (const testCase of cases) {
    try { results.push({ name: testCase.name, ok: true, output: await testCase.run() }); }
    catch (error) { results.push({ name: testCase.name, ok: false, error: error instanceof Error ? error.message : String(error) }); }
  }
  await writeFile(join(outputDir, "runs.jsonl"), `${results.map((result) => JSON.stringify(result)).join("\n")}\n`, "utf8");
  return results;
}
export function assertEvalResults(results: readonly EvalResult[]): void { const failed = results.filter((result) => !result.ok); if (failed.length > 0) throw new Error(`evals failed: ${failed.map((result) => result.name).join(", ")}`); }
