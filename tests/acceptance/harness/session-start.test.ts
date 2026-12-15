import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const REPO_ROOT = process.cwd();
const HOOK = path.join(REPO_ROOT, ".claude", "hooks", "session-start.mjs");
const projects: string[] = [];

afterEach(() => {
  for (const dir of projects.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function write(dir: string, file: string, value: unknown): void {
  mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  writeFileSync(path.join(dir, file), JSON.stringify(value));
}

function git(dir: string, ...args: string[]): void {
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
    cwd: dir,
    stdio: "ignore",
  });
}

// A project that locks zod 4.6.7, with `installed` as what node_modules holds.
function project(installed: string | null): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "pr-storyboard-session-"));
  projects.push(dir);
  write(dir, "package.json", { dependencies: { zod: "^4.0.0" } });
  write(dir, "package-lock.json", { packages: { "node_modules/zod": { version: "4.6.7" } } });
  if (installed !== null) write(dir, "node_modules/zod/package.json", { version: installed });
  writeFileSync(path.join(dir, ".gitignore"), "node_modules/\n");
  git(dir, "init", "-q", "-b", "main");
  git(dir, "add", ".gitignore", "package.json", "package-lock.json");
  git(dir, "commit", "-q", "-m", "first commit");
  git(dir, "switch", "-q", "-c", "feat/demo");
  git(dir, "commit", "-q", "--allow-empty", "-m", "work on demo");
  return dir;
}

function start(dir: string): { context: string; systemMessage: string | undefined } {
  const result = spawnSync(process.execPath, [HOOK], {
    input: JSON.stringify({ hook_event_name: "SessionStart", source: "startup", cwd: dir }),
    encoding: "utf8",
    env: { ...process.env, CLAUDE_PROJECT_DIR: dir },
  });
  expect(result.status).toBe(0);
  const output = JSON.parse(result.stdout) as {
    hookSpecificOutput: { hookEventName: string; additionalContext: string };
    systemMessage?: string;
  };
  expect(output.hookSpecificOutput.hookEventName).toBe("SessionStart");
  return {
    context: output.hookSpecificOutput.additionalContext,
    systemMessage: output.systemMessage,
  };
}

describe("session start hook", () => {
  it("is registered for SessionStart", () => {
    const settings = JSON.parse(
      readFileSync(path.join(REPO_ROOT, ".claude/settings.json"), "utf8"),
    ) as {
      hooks: { SessionStart?: { hooks: { command: string }[] }[] };
    };
    const commands = (settings.hooks.SessionStart ?? []).flatMap(({ hooks }) =>
      hooks.map((h) => h.command),
    );
    expect(commands.some((c) => c.includes(".claude/hooks/session-start.mjs"))).toBe(true);
  });

  it("tells the agent the branch, its distance from main, uncommitted files, and recent commits", () => {
    const dir = project("4.6.7");
    writeFileSync(path.join(dir, "notes.txt"), "draft\n");
    const { context, systemMessage } = start(dir);

    expect(context).toContain("Branch: feat/demo");
    expect(context).toContain("1 ahead and 0 behind main");
    expect(context).toContain("1 uncommitted file");
    expect(context).toMatch(/[0-9a-f]{7} work on demo\n.*[0-9a-f]{7} first commit/s);
    expect(context).toContain("Dependencies: match package-lock.json");
    expect(systemMessage).toBeUndefined();
  });

  it.each([
    [null, "zod is not installed"],
    ["4.5.0", "zod 4.5.0 is installed but package-lock.json wants 4.6.7"],
  ])("asks for `npm ci` when node_modules holds %s", (installed, problem) => {
    const { context, systemMessage } = start(project(installed));
    expect(context).toContain(problem);
    expect(context).toContain("Run `npm ci` before any check");
    expect(systemMessage).toContain(problem);
  });

  it.each(["package.json", "package-lock.json"])(
    "says the dependencies were not checked when %s is missing",
    (file) => {
      const dir = project("4.6.7");
      rmSync(path.join(dir, file));
      const { context, systemMessage } = start(dir);
      expect(context).toContain(`Dependencies: not checked (cannot read ${file})`);
      expect(context).not.toContain("match package-lock.json");
      expect(systemMessage).toContain(`cannot read ${file}`);
    },
  );

  it.each([
    ["absent", { lockfileVersion: 1, dependencies: { zod: { version: "4.6.7" } } }],
    ["null", { lockfileVersion: 3, packages: null }],
    ["an array", { lockfileVersion: 3, packages: [] }],
  ])("says the dependencies were not checked when the lockfile packages map is %s", (_, lock) => {
    const dir = project("4.6.7");
    write(dir, "package-lock.json", lock);
    const { context, systemMessage } = start(dir);
    expect(context).toContain("Dependencies: not checked (package-lock.json has no packages map");
    expect(systemMessage).toContain("not checked");
  });

  it.each([
    [{ zod: "^4.0.0", yaml: "^2.0.0" }, "yaml is not in package-lock.json"],
    [{ "../outside": "1.0.0" }, "../outside is not a valid package name"],
  ])("reports a dependency it cannot verify: %j", (dependencies, problem) => {
    const dir = project("4.6.7");
    write(dir, "package.json", { dependencies });
    write(dir, "outside/package.json", { version: "1.0.0" });
    const { context, systemMessage } = start(dir);
    expect(context).toContain(problem);
    expect(context).toContain("Run `npm ci`");
    expect(systemMessage).toContain(problem);
  });
});
