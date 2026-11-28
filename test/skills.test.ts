import { describe, expect, it } from "vitest";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  NodeSkillFileSystem,
  SkillRegistry,
  formatSkillInvocation,
  loadSkills,
  parseSkillFrontmatter,
  snapshotSkills,
  type SkillFileSystem,
  type SkillSource,
} from "../src/context/index.ts";
import { err, fsError, ok, type Result } from "../src/tools/result.ts";
import type { FsError } from "../src/tools/result.ts";

class FakeSkillFs implements SkillFileSystem {
  readonly files = new Map<string, string>();
  readonly dirs = new Set<string>(["/skills", "/user-skills"]);
  unreadable = new Set<string>();

  async listDirectory(path: string): Promise<Result<string[], FsError>> {
    if (!this.dirs.has(path)) {
      return err(fsError("not_found", "no such directory", path));
    }
    const prefix = `${path}/`;
    const names = new Set<string>();
    for (const child of [...this.files.keys(), ...this.dirs]) {
      if (child.startsWith(prefix) && !child.slice(prefix.length).includes("/")) {
        names.add(child.slice(prefix.length));
      }
    }
    return ok([...names]);
  }

  async readTextFile(path: string): Promise<Result<string, FsError>> {
    if (this.unreadable.has(path)) {
      return err(fsError("permission_denied", "blocked", path));
    }
    const content = this.files.get(path);
    return content === undefined
      ? err(fsError("not_found", "no such file", path))
      : ok(content);
  }

  async isDirectory(path: string): Promise<boolean> {
    return this.dirs.has(path);
  }

  async pathExists(path: string): Promise<boolean> {
    return this.files.has(path) || this.dirs.has(path);
  }
}

function skillFile(name: string, description: string, body = "do things carefully"): string {
  return `---\nname: ${name}\ndescription: ${description}\n---\n${body}`;
}

function seededFs(): FakeSkillFs {
  const fs = new FakeSkillFs();
  fs.dirs.add("/skills/code-review").add("/skills/bad-name").add("/skills/no-description")
    .add("/skills/broken").add("/skills/.hidden").add("/user-skills/code-review");
  fs.files.set("/skills/code-review/SKILL.md", skillFile("code-review", "reviews diffs", "REVIEW-BODY"));
  fs.files.set("/skills/root-skill.md", skillFile("root-skill", "root level skill"));
  fs.files.set("/skills/bad-name/SKILL.md", skillFile("Bad_Name", "invalid metadata name"));
  fs.files.set("/skills/no-description/SKILL.md", "---\nname: no-description\n---\nbody");
  fs.files.set("/skills/broken/SKILL.md", "---\nname: broken\ndescription: x\nbody without closing fence");
  fs.files.set("/skills/.hidden/SKILL.md", skillFile("hidden", "must be skipped"));
  fs.files.set(
    "/user-skills/code-review/SKILL.md",
    skillFile("code-review", "shadowing duplicate from user source"),
  );
  return fs;
}

const sources: SkillSource[] = [
  { path: "/skills", label: "project" },
  { path: "/user-skills", label: "user" },
];

describe("frontmatter parser (D71)", () => {
  it("parses strings, booleans and quoted values", () => {
    const parsed = parseSkillFrontmatter(
      '---\nname: demo\ndescription: "quoted text"\ndisable-model-invocation: true\n---\nbody text',
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) {
      throw new Error("expected parse ok");
    }
    expect(parsed.value.frontmatter).toEqual({
      name: "demo",
      description: "quoted text",
      "disable-model-invocation": true,
    });
    expect(parsed.value.body).toBe("body text");
  });

  it("treats missing frontmatter as empty metadata rather than an error", () => {
    const parsed = parseSkillFrontmatter("just markdown");
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.value.frontmatter).toEqual({});
      expect(parsed.value.body).toBe("just markdown");
    }
  });

  it("rejects unclosed fences and unsupported YAML lines with structured errors", () => {
    const unclosed = parseSkillFrontmatter("---\nname: x\nbody");
    expect(unclosed.ok).toBe(false);
    if (!unclosed.ok) {
      expect(unclosed.error.message).toMatch(/closing --- fence/);
    }
    const badSyntax = parseSkillFrontmatter("---\nnested:\n  - a\n---\nbody");
    expect(badSyntax.ok).toBe(false);
    if (!badSyntax.ok) {
      expect(badSyntax.error.message).toMatch(/unsupported frontmatter syntax/);
    }
  });
});

describe("skill loading and provenance (D71)", () => {
  it("loads SKILL.md files and root markdown, skipping dot directories", async () => {
    const { skills, diagnostics } = await loadSkills(seededFs(), sources);
    const names = skills.map((skill) => skill.name).sort();
    expect(names).toEqual(["code-review", "root-skill"]);
    const review = skills.find((skill) => skill.name === "code-review")!;
    expect(review.content).toBe("REVIEW-BODY");
    expect(review.source).toBe("project");
    expect(review.filePath).toBe("/skills/code-review/SKILL.md");
    expect(diagnostics.filter((d) => d.code === "invalid_metadata").length).toBeGreaterThan(0);
  });

  it("emits structured diagnostics for bad metadata and parse failures", async () => {
    const { diagnostics } = await loadSkills(seededFs(), sources);
    const codes = diagnostics.map((d) => d.code).sort();
    expect(codes).toContain("invalid_metadata");
    expect(codes).toContain("parse_failed");
    const broken = diagnostics.find((d) => d.path.includes("broken"));
    expect(broken?.message).toMatch(/closing --- fence/);
  });

  it("reports read failures without aborting the whole scan", async () => {
    const fs = seededFs();
    fs.unreadable.add("/skills/code-review/SKILL.md");
    const { skills, diagnostics } = await loadSkills(fs, sources);
    // project 来源读取失败：诊断落账，同名技能由 user 来源接管，扫描不中断
    const review = skills.find((skill) => skill.name === "code-review");
    expect(review?.source).toBe("user");
    expect(diagnostics.some((d) => d.code === "read_failed" && d.path.includes("code-review"))).toBe(true);
    // 其他技能不受影响
    expect(skills.some((skill) => skill.name === "root-skill")).toBe(true);
  });

  it("deduplicates by name with first-source priority and provenance diagnostics", async () => {
    const { skills, diagnostics } = await loadSkills(seededFs(), sources);
    const reviews = skills.filter((skill) => skill.name === "code-review");
    expect(reviews).toHaveLength(1);
    expect(reviews[0]?.source).toBe("project");
    const duplicate = diagnostics.find((d) => d.code === "duplicate_skill");
    expect(duplicate?.message).toContain("user");
    expect(duplicate?.path).toContain("/user-skills/");
  });

  it("silently skips source directories that do not exist yet", async () => {
    const result = await loadSkills(new FakeSkillFs(), [
      { path: "/not-created", label: "user" },
    ]);
    expect(result.skills).toEqual([]);
    expect(result.diagnostics).toEqual([]);
  });
});

describe("invocation formatting and snapshot semantics (D71)", () => {
  it("wraps skills in the <skill> block with location", () => {
    const text = formatSkillInvocation({
      name: "code-review",
      description: "reviews diffs",
      content: "BODY",
      filePath: "/skills/code-review/SKILL.md",
      disableModelInvocation: false,
      source: "project",
    });
    expect(text).toContain('<skill name="code-review" location="code-review">');
    expect(text).toContain("BODY");
    expect(text).toContain("</skill>");
  });

  it("hot reload takes effect on the next snapshot while in-flight snapshots stay frozen", async () => {
    const fs = seededFs();
    const registry = new SkillRegistry(fs, sources);
    const first = await registry.reload();
    expect(first.skills.map((s) => s.name).sort()).toEqual(["code-review", "root-skill"]);
    const inFlight = registry.snapshot();

    // 运行期新增一个技能目录并重载
    fs.dirs.add("/skills/newcomer");
    fs.files.set("/skills/newcomer/SKILL.md", skillFile("newcomer", "added after first load"));
    const second = await registry.reload();

    const secondNames = second.skills.map((s) => s.name).sort();
    expect(secondNames).toEqual(["code-review", "newcomer", "root-skill"]);
    // 旧快照保持冻结：在途轮次继续用旧配置
    expect(inFlight.map((s) => s.name).sort()).toEqual(["code-review", "root-skill"]);
    // 浅拷贝隔离：改快照不污染注册表
    const snap = registry.snapshot();
    snap[0]!.name = "tampered";
    expect(registry.snapshot()[0]?.name).not.toBe("tampered");
    expect(snapshotSkills([])).toEqual([]);
  });
});

describe("NodeSkillFileSystem adapter (D71)", () => {
  it("loads real skills from a temp directory end to end", async () => {
    const root = await mkdtemp(join(tmpdir(), "pi-agent-skills-"));
    try {
      const skillDir = join(root, "demo-skill");
      await mkdir(skillDir);
      await writeFile(
        join(skillDir, "SKILL.md"),
        "---\nname: demo-skill\ndescription: real fs skill\n---\nreal body\n",
      );
      const adapter = new NodeSkillFileSystem();
      const { skills, diagnostics } = await loadSkills(adapter, [{ path: root, label: "test" }]);
      expect(diagnostics).toEqual([]);
      expect(skills).toHaveLength(1);
      expect(skills[0]?.name).toBe("demo-skill");
      expect(skills[0]?.content).toBe("real body");
      expect(await adapter.isDirectory(skillDir)).toBe(true);
      expect(await adapter.pathExists(join(root, "missing"))).toBe(false);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
