import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const HOOK = path.join(process.cwd(), ".claude", "hooks", "storyboard-on-push.mjs");
const dirs: Array<string> = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const OPEN_PR = {
  number: 83,
  url: "https://github.com/Kei-naga/PR-Storyboard/pull/83",
  state: "OPEN",
  headRefOid: "abc123",
  headRepositoryOwner: { login: "Kei-naga" },
  headRepository: { name: "PR-Storyboard" },
};

/** A project directory and a stand-in for `gh` that prints `pr`, or fails when it is null. */
function project(pr: object | null): { dir: string; gh: string } {
  const dir = mkdtempSync(path.join(os.tmpdir(), "pr-storyboard-push-hook-"));
  dirs.push(dir);
  const gh = path.join(dir, "fake-gh.mjs");
  writeFileSync(
    gh,
    pr === null
      ? "process.stderr.write('no pull requests found'); process.exit(1);\n"
      : `process.stdout.write(${JSON.stringify(JSON.stringify(pr))});\n`,
  );
  return { dir, gh };
}

function runHook(command: string, setup: { dir: string; gh: string }): string {
  const result = spawnSync(process.execPath, [HOOK], {
    input: JSON.stringify({
      hook_event_name: "PostToolUse",
      tool_name: "Bash",
      tool_input: { command },
      cwd: setup.dir,
    }),
    encoding: "utf8",
    env: { ...process.env, CLAUDE_PROJECT_DIR: setup.dir, PR_STORYBOARD_GH: setup.gh },
  });
  expect(result.status).toBe(0);
  return result.stdout;
}

function contextOf(stdout: string): string {
  const output = JSON.parse(stdout) as {
    hookSpecificOutput: { hookEventName: string; additionalContext: string };
  };
  expect(output.hookSpecificOutput.hookEventName).toBe("PostToolUse");
  return output.hookSpecificOutput.additionalContext;
}

describe("storyboard-on-push hook", () => {
  it.each([
    "git push -u origin feat/publish",
    "git -C repo push",
    'gh pr create --title "Publish boards" --body x',
    "npm run check && git push",
  ])("asks for the board of the open PR after `%s`", (command) => {
    const context = contextOf(runHook(command, project(OPEN_PR)));

    expect(context).toContain("PR #83");
    expect(context).toContain("abc123");
    expect(context).toContain("`storyboard` prompt of the `pr-storyboard` MCP server for pr=83");
    expect(context).toContain("--target github-pages --push");
    expect(context).toContain("comment --board");
  });

  it.each([
    "git status",
    "git pushd",
    "echo git-push",
    "gh pr view",
    "git push origin HEAD:refs/heads/gh-pages",
  ])("stays silent after `%s`", (command) => {
    expect(runHook(command, project(OPEN_PR))).toBe("");
  });

  it.each([
    ["the branch has no PR", null],
    ["the PR is closed", { ...OPEN_PR, state: "CLOSED" }],
    ["the PR is merged", { ...OPEN_PR, state: "MERGED" }],
  ])("stays silent when %s", (_name, pr) => {
    expect(runHook("git push", project(pr))).toBe("");
  });

  it("stays silent when this commit already has a board", () => {
    const setup = project(OPEN_PR);
    const boardDir = path.join(setup.dir, ".storyboard", "kei-naga", "pr-storyboard", "83-abc123");
    mkdirSync(boardDir, { recursive: true });
    writeFileSync(path.join(boardDir, "board.json"), "{}");

    expect(runHook("git push", setup)).toBe("");
    expect(contextOf(runHook("git push", project({ ...OPEN_PR, headRefOid: "def456" })))).toContain(
      "def456",
    );
  });
});
