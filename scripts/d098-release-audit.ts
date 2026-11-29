import { access, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const required = ["README.md", "CHANGELOG.md", "docs/api-manifest.json", "src/cli/index.ts", "src/extensions/index.ts", "src/evals/index.ts"];
let failed = 0;
for (const relative of required) {
  try { await access(join(root, relative)); console.log(`✓ ${relative}`); }
  catch { console.error(`✗ missing ${relative}`); failed += 1; }
}
const packageJson = JSON.parse(await readFile(join(root, "package.json"), "utf8")) as { name?: string; files?: string[] };
if (packageJson.name === "pi-agent") console.log("✓ package name"); else { console.error("✗ package name"); failed += 1; }
if (packageJson.files?.includes("src")) console.log("✓ package files include src"); else { console.error("✗ package files include src"); failed += 1; }
if (failed > 0) { console.error(`release audit failed: ${failed}`); process.exitCode = 1; } else console.log("release audit passed");
