import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const REPO_ROOT = process.cwd();
const CLAUDE_HOOK = path.join(REPO_ROOT, ".claude", "hooks", "adr-on-stop.mjs");
const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

function writeText(dir: string, file: string, content: string): void {
  mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  writeFileSync(path.join(dir, file), content);
}

function writeJson(dir: string, file: string, value: unknown): void {
  writeText(dir, file, `${JSON.stringify(value, null, 2)}\n`);
}

function git(dir: string, ...args: string[]): void {
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
    cwd: dir,
    stdio: "ignore",
  });
}

function setupRepo(withAgyHooks = false): string {
  const dir = makeTempDir("pr-storyboard-adr-stop-");
  writeJson(dir, "package.json", {
    dependencies: { zod: "^4.0.0" },
    devDependencies: {},
  });
  writeText(dir, "src/core/a.ts", "export const a = 1;\n");
  if (withAgyHooks) {
    mkdirSync(path.join(dir, ".agents", "hooks"), { recursive: true });
    mkdirSync(path.join(dir, ".claude", "hooks"), { recursive: true });
    copyFileSync(
      path.join(REPO_ROOT, ".agents", "hooks", "check-on-stop.mjs"),
      path.join(dir, ".agents", "hooks", "check-on-stop.mjs"),
    );
    copyFileSync(
      path.join(REPO_ROOT, ".agents", "hooks", "lib.mjs"),
      path.join(dir, ".agents", "hooks", "lib.mjs"),
    );
    copyFileSync(CLAUDE_HOOK, path.join(dir, ".claude", "hooks", "adr-on-stop.mjs"));
  }
  git(dir, "init", "-q", "-b", "main");
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", "initial commit");
  git(dir, "switch", "-q", "-c", "feat/demo");
  return dir;
}

function runClaudeHook(
  dir: string,
  payload: Record<string, unknown> = {},
): { status: number | null; stderr: string } {
  const result = spawnSync(process.execPath, [CLAUDE_HOOK], {
    input: JSON.stringify(payload),
    env: { ...process.env, CLAUDE_PROJECT_DIR: dir },
    encoding: "utf8",
  });
  return { status: result.status, stderr: result.stderr ?? "" };
}

function runAgyStopHook(dir: string): Record<string, unknown> {
  const result = spawnSync(process.execPath, ["./hooks/check-on-stop.mjs"], {
    cwd: path.join(dir, ".agents"),
    input: JSON.stringify({
      continuationActive: false,
      fullyIdle: true,
      terminationReason: "NO_TOOL_CALL",
    }),
    encoding: "utf8",
  });
  expect(result.status).toBe(0);
  expect(result.stdout.trim()).not.toBe("");
  return JSON.parse(result.stdout) as Record<string, unknown>;
}

describe("adr-on-stop hook", () => {
  it("is registered in .claude/settings.json Stop hooks", () => {
    const settings = JSON.parse(
      readFileSync(path.join(REPO_ROOT, ".claude/settings.json"), "utf8"),
    ) as {
      hooks: { Stop?: { hooks: { command: string }[] }[] };
    };
    const commands = (settings.hooks.Stop ?? []).flatMap(({ hooks }) =>
      hooks.map((h) => h.command),
    );
    expect(commands.some((c) => c.includes(".claude/hooks/adr-on-stop.mjs"))).toBe(true);
  });

  it("blocks when an uncommitted dependency is added to package.json", () => {
    const dir = setupRepo();
    writeJson(dir, "package.json", {
      dependencies: { zod: "^4.0.0", yaml: "^2.9.1" },
      devDependencies: {},
    });

    const result = runClaudeHook(dir);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("`yaml`");
    expect(result.stderr).toContain("docs/adr/");
  });

  it("blocks when a committed dependency is added to package.json", () => {
    const dir = setupRepo();
    writeJson(dir, "package.json", {
      dependencies: { zod: "^4.0.0", yaml: "^2.9.1" },
      devDependencies: {},
    });
    git(dir, "add", "package.json");
    git(dir, "commit", "-q", "-m", "Add yaml dependency");

    const result = runClaudeHook(dir);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("`yaml`");
  });

  it("allows stopping when an untracked ADR is added alongside a new dependency", () => {
    const dir = setupRepo();
    writeJson(dir, "package.json", {
      dependencies: { zod: "^4.0.0", yaml: "^2.9.1" },
      devDependencies: {},
    });
    writeText(dir, "docs/adr/0002-x.md", "# ADR-0002: Add yaml\n");

    const result = runClaudeHook(dir);
    expect(result.status).toBe(0);
  });

  it("blocks when a new area directory is added under src/", () => {
    const dir = setupRepo();
    writeText(dir, "src/newarea/x.ts", "export const x = 1;\n");

    const result = runClaudeHook(dir);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("src/newarea/");
  });

  it("allows files inside an existing src/ area or directly under src/", () => {
    const dir = setupRepo();
    writeText(dir, "src/core/b.ts", "export const b = 2;\n");
    writeText(dir, "src/x.ts", "export const x = 3;\n");

    const result = runClaudeHook(dir);
    expect(result.status).toBe(0);
  });

  it.each([
    ".claude/hooks/x.sh",
    ".claude/settings.json",
    ".agents/hooks.json",
    ".agents/hooks/x.mjs",
  ])("blocks when harness path %s is added or changed", (harnessFile) => {
    const dir = setupRepo();
    writeText(dir, harnessFile, "{}\n");

    const result = runClaudeHook(dir);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain(harnessFile);
  });

  it("ignores devDependencies additions and existing dependency version updates", () => {
    const dir = setupRepo();
    writeJson(dir, "package.json", {
      dependencies: { zod: "^4.1.0" },
      devDependencies: { vitest: "^5.1.2" },
    });

    const result = runClaudeHook(dir);
    expect(result.status).toBe(0);
  });

  it("allows stopping when stop_hook_active is true", () => {
    const dir = setupRepo();
    writeJson(dir, "package.json", {
      dependencies: { zod: "^4.0.0", yaml: "^2.9.1" },
      devDependencies: {},
    });

    const result = runClaudeHook(dir, { stop_hook_active: true });
    expect(result.status).toBe(0);
  });

  it("allows stopping when a commit has a non-empty ADR-Not-Needed trailer, and rejects an empty one", () => {
    const dir = setupRepo();
    writeJson(dir, "package.json", {
      dependencies: { zod: "^4.0.0", yaml: "^2.9.1" },
      devDependencies: {},
    });
    git(dir, "add", "package.json");
    git(dir, "commit", "-q", "-m", "Update deps", "-m", "ADR-Not-Needed:");

    expect(runClaudeHook(dir).status).toBe(2);

    git(
      dir,
      "commit",
      "-q",
      "--amend",
      "-m",
      "Update deps",
      "-m",
      "ADR-Not-Needed: only renames a dependency",
    );

    expect(runClaudeHook(dir).status).toBe(0);
  });

  it("allows stopping when there are no changes or outside a git repository", () => {
    const cleanRepo = setupRepo();
    expect(runClaudeHook(cleanRepo).status).toBe(0);

    const nonGit = makeTempDir("pr-storyboard-non-git-");
    expect(runClaudeHook(nonGit).status).toBe(0);
  });

  it("integrates with Antigravity check-on-stop.mjs to request continue until an ADR is added", () => {
    const dir = setupRepo(true);
    writeText(dir, "src/newarea/x.ts", "export const x = 1;\n");

    const blocked = runAgyStopHook(dir);
    expect(blocked.decision).toBe("continue");
    expect(blocked.reason).toContain("docs/adr/");

    writeText(dir, "docs/adr/0002-newarea.md", "# ADR-0002: New area\n");
    expect(runAgyStopHook(dir)).toEqual({ decision: "stop" });
  });
});
