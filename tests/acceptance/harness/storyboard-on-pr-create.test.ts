import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const HOOK = path.join(process.cwd(), ".claude", "hooks", "storyboard-on-pr-create.mjs");
const dirs: Array<string> = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const OPEN_PR = {
  number: 83,
  url: "https://github.com/Kei-naga/PR-Storyboard/pull/83",
  state: "OPEN",
  headRefOid: "abc123",
};

function tempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "pr-storyboard-pr-hook-"));
  dirs.push(dir);
  return dir;
}

/** A stand-in for `gh` that prints `pr` for `gh pr view` run in `expectedCwd`, and fails otherwise. */
function fakeGh(pr: object | null, expectedCwd: string): string {
  const gh = path.join(tempDir(), "fake-gh.mjs");
  writeFileSync(
    gh,
    [
      `if (process.cwd() !== ${JSON.stringify(expectedCwd)} || ${pr === null}) process.exit(1);`,
      `process.stdout.write(${JSON.stringify(JSON.stringify(pr))});`,
    ].join("\n"),
  );
  return gh;
}

function runHook(
  command: string,
  options: { pr: object | null; cwd?: string; projectDir?: string },
): string {
  const cwd = options.cwd ?? tempDir();
  const result = spawnSync(process.execPath, [HOOK], {
    input: JSON.stringify({
      hook_event_name: "PostToolUse",
      tool_name: "Bash",
      tool_input: { command },
      cwd,
    }),
    encoding: "utf8",
    env: {
      ...process.env,
      CLAUDE_PROJECT_DIR: options.projectDir ?? cwd,
      PR_STORYBOARD_GH: fakeGh(options.pr, cwd),
    },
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

describe("storyboard-on-pr-create hook", () => {
  it.each([
    'gh pr create --title "Publish boards" --body x',
    "git push -u origin feat/x && gh pr create --fill",
    'gh pr create --title "Fix gh-pages links"',
  ])("asks for the board of the new PR after `%s`", (command) => {
    const context = contextOf(runHook(command, { pr: OPEN_PR }));

    expect(context).toContain("PR #83");
    expect(context).toContain("abc123");
    expect(context).toContain("`pr-storyboard` MCP server");
    expect(context).toContain("render_board");
    expect(context).toContain("publish_board for pr=83");
    // The agent cannot load an MCP prompt itself, and publishing needs no paths or build output.
    expect(context).not.toContain("prompt");
    expect(context).not.toContain("boardPath");
    expect(context).not.toContain("dist/");
  });

  it.each(["git push -u origin feat/x", "gh pr view", "gh pr edit --body x", "echo gh-pr-create"])(
    "stays silent after `%s`",
    (command) => {
      expect(runHook(command, { pr: OPEN_PR })).toBe("");
    },
  );

  it.each([
    ["gh finds no PR", null],
    ["the PR is closed", { ...OPEN_PR, state: "CLOSED" }],
    ["the PR URL is not a GitHub pull request", { ...OPEN_PR, url: "https://evil.example/x" }],
    ["the head SHA is not hexadecimal", { ...OPEN_PR, headRefOid: "../x" }],
  ])("stays silent when %s", (_name, pr) => {
    expect(runHook("gh pr create --fill", { pr })).toBe("");
  });

  it("asks gh about the session's directory, not the main checkout", () => {
    const worktree = tempDir();

    const stdout = runHook("gh pr create --fill", {
      pr: OPEN_PR,
      cwd: worktree,
      projectDir: tempDir(),
    });

    expect(contextOf(stdout)).toContain("PR #83");
  });

  it("stays silent when this commit already has a board under the base repository", () => {
    const cwd = tempDir();
    const boardDir = path.join(cwd, ".storyboard", "kei-naga", "pr-storyboard", "83-abc123");
    mkdirSync(boardDir, { recursive: true });
    writeFileSync(path.join(boardDir, "board.json"), "{}");

    expect(runHook("gh pr create --fill", { pr: OPEN_PR, cwd })).toBe("");
    expect(
      contextOf(runHook("gh pr create --fill", { pr: { ...OPEN_PR, headRefOid: "def456" }, cwd })),
    ).toContain("def456");
  });
});
