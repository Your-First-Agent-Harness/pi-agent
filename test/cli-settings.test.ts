import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { formatHelp, parseArgs } from "../src/cli/args.ts";
import { assertToolsAllowed, resolveSettings, settingsPaths, trustProject } from "../src/cli/settings.ts";

const dirs: string[] = [];
async function tempDir(): Promise<string> { const path = await mkdtemp(join(tmpdir(), "pi-cli-")); dirs.push(path); return path; }
afterEach(async () => { await Promise.all(dirs.splice(0).map((path) => rm(path, { recursive: true, force: true }))); });

describe("D90 CLI args", () => {
  it("parses modes, overrides, messages and diagnostics", () => {
    const args = parseArgs(["--mode", "json-event", "--model", "demo", "--approve", "hello"]);
    expect(args.mode).toBe("json-event"); expect(args.model).toBe("demo"); expect(args.approve).toBe(true); expect(args.messages).toEqual(["hello"]);
    expect(parseArgs(["--mode", "bad"]).diagnostics[0]?.type).toBe("error");
  });
  it("renders stable help text", () => { expect(formatHelp()).toContain("--project-dir <path>"); });
});

describe("D90 settings and trust", () => {
  it("resolves defaults < user < project < env < cli", async () => {
    const root = await tempDir(); const user = join(root, "user"); const project = join(root, "project");
    const paths = settingsPaths(user, project);
    await writeFile(paths.userFile, JSON.stringify({ model: "user-model", reserveTokens: 10 }), "utf8").catch(async () => { const { mkdir } = await import("node:fs/promises"); await mkdir(join(user), { recursive: true }); await writeFile(paths.userFile, JSON.stringify({ model: "user-model", reserveTokens: 10 }), "utf8"); });
    const { mkdir } = await import("node:fs/promises"); await mkdir(join(project, ".pi"), { recursive: true }); await writeFile(paths.projectFile, JSON.stringify({ model: "project-model", reserveTokens: 20 }), "utf8");
    const settings = await resolveSettings({ userDir: user, projectDir: project, env: { PI_MODEL_NAME: "env-model" }, cli: parseArgs(["--model", "cli-model", "--approve"]) });
    expect(settings.model).toBe("cli-model"); expect(settings.reserveTokens).toBe(20); expect(settings.projectTrusted).toBe(true); expect(settings.toolsAllowed).toBe(true);
  });
  it("blocks tools in an untrusted project and permits an explicit trust", async () => {
    const root = await tempDir(); const user = join(root, "user"); const project = join(root, "project");
    const untrusted = await resolveSettings({ userDir: user, projectDir: project, cli: parseArgs([]) });
    expect(() => assertToolsAllowed(untrusted)).toThrow(/not trusted/);
    await trustProject(user, project);
    const trusted = await resolveSettings({ userDir: user, projectDir: project, cli: parseArgs([]) });
    expect(() => assertToolsAllowed(trusted)).not.toThrow();
  });
});
