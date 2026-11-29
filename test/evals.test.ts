import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, describe, expect, it } from "vitest";
import { assertEvalResults, runEvals } from "../src/evals/index.ts";
const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((path) => rm(path, { recursive: true, force: true }))); });

describe("D97 eval runner", () => {
  it("runs deterministic cases and writes runs.jsonl", async () => {
    const root = await mkdtemp(join(tmpdir(), "pi-eval-")); roots.push(root);
    const results = await runEvals([{ name: "faux", run: async () => ({ answer: "ok" }) }], root);
    expect(results[0]?.ok).toBe(true); expect((await readFile(join(root, "runs.jsonl"), "utf8"))).toContain("faux"); expect(() => assertEvalResults(results)).not.toThrow();
  });
  it("preserves failure evidence and blocks the gate", async () => {
    const root = await mkdtemp(join(tmpdir(), "pi-eval-")); roots.push(root);
    const results = await runEvals([{ name: "broken", run: async () => { throw new Error("evidence"); } }], root);
    expect(results[0]).toMatchObject({ name: "broken", ok: false, error: "evidence" }); expect(() => assertEvalResults(results)).toThrow(/broken/);
  });
});
