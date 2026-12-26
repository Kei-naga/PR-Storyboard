import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runCli } from "../../../src/cli/index.js";
import { analyzePr, LocalFileBoardStore, renderAndSaveBoard } from "../../../src/core/index.js";
import { buildPr } from "../../support/builders/index.js";
import { createTestWorld } from "../../support/world.js";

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
  const dir = mkdtempSync(path.join(os.tmpdir(), "behavvy-pr-hook-"));
  dirs.push(dir);
  return dir;
}

function git(cwd: string, ...args: Array<string>): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
}

interface HookOptions {
  /** What `gh pr view` finds from `cwd`; null when it fails. */
  pr: object | null;
  cwd?: string;
  projectDir?: string;
}

async function runHookWith(stdin: string, options: HookOptions): Promise<string> {
  const cwd = options.cwd ?? tempDir();
  const out: Array<string> = [];
  const code = await runCli(["hook", "pr-create"], {
    cwd: tempDir(),
    readStdin: () => stdin,
    env: { CLAUDE_PROJECT_DIR: options.projectDir ?? cwd },
    runProgram: (program, args, dir) => {
      if (program === "git") return git(dir, ...args);
      if (options.pr === null || dir !== cwd) throw new Error("no pull requests found");
      return JSON.stringify(options.pr);
    },
    stdout: (text) => out.push(text),
    stderr: (text) => out.push(text),
  });
  expect(code).toBe(0);
  return out.join("\n");
}

function runHook(command: string, options: HookOptions): Promise<string> {
  const cwd = options.cwd ?? tempDir();
  const input = {
    hook_event_name: "PostToolUse",
    tool_name: "Bash",
    tool_input: { command },
    cwd,
  };
  return runHookWith(JSON.stringify(input), { ...options, cwd });
}

function contextOf(stdout: string): string {
  const output = JSON.parse(stdout) as {
    hookSpecificOutput: { hookEventName: string; additionalContext: string };
  };
  expect(output.hookSpecificOutput.hookEventName).toBe("PostToolUse");
  return output.hookSpecificOutput.additionalContext;
}

/** Saves a board of the change at the PR's head, made for `prNumber` or for no pull request. */
async function saveBoard(home: string, prNumber: number | null = OPEN_PR.number): Promise<string> {
  const { pullRequest, ...change } = buildPr()
    .withRepo("Kei-naga/PR-Storyboard")
    .withNumber(prNumber ?? OPEN_PR.number)
    .withShas("fff000", OPEN_PR.headRefOid)
    .build();
  const { boardPath } = await renderAndSaveBoard({
    facts: analyzePr(prNumber === null ? change : { ...change, pullRequest }),
    narrative: null,
    clock: createTestWorld().clock,
    generation: { mode: "manual", generator: "test" },
    store: new LocalFileBoardStore(path.join(home, ".behavvy")),
  });
  return boardPath;
}

describe("behavvy hook pr-create", () => {
  it("asks for the board of the new PR", async () => {
    const context = contextOf(await runHook("gh pr create --fill", { pr: OPEN_PR }));

    expect(context).toContain("PR #83");
    expect(context).toContain("abc123");
    expect(context).toContain("`behavvy` MCP server");
    expect(context).toContain("render_board");
    expect(context).toContain("start_board for pr=83");
    // The agent cannot load an MCP prompt itself, and publishing needs no paths or build output.
    expect(context).not.toContain("prompt");
    expect(context).not.toContain("boardPath");
    expect(context).not.toContain("dist/");
  });

  it("stays silent after a command that only mentions `gh pr create`", async () => {
    const command = 'gh issue create --body "run gh pr create later"';
    expect(await runHook(command, { pr: OPEN_PR })).toBe("");
  });

  it.each([
    ["gh finds no PR", null],
    ["the PR is closed", { ...OPEN_PR, state: "CLOSED" }],
    ["the PR URL is not a GitHub pull request", { ...OPEN_PR, url: "https://evil.example/x" }],
    ["the PR URL names no repository", { ...OPEN_PR, url: "https://github.com/../x/pull/83" }],
    ["the head SHA is not hexadecimal", { ...OPEN_PR, headRefOid: "../x" }],
  ])("stays silent when %s", async (_name, pr) => {
    expect(await runHook("gh pr create --fill", { pr })).toBe("");
  });

  it.each(["", "not json", "null", "{}", '{"tool_input":{"file_path":"a.ts"}}'])(
    "stays silent for the input %j",
    async (stdin) => {
      expect(await runHookWith(stdin, { pr: OPEN_PR })).toBe("");
    },
  );

  it("stays silent when its input cannot be read", async () => {
    const out: Array<string> = [];
    const code = await runCli(["hook", "pr-create"], {
      readStdin: () => {
        throw new Error("EAGAIN");
      },
      stdout: (text) => out.push(text),
      stderr: (text) => out.push(text),
    });

    expect([code, out]).toEqual([0, []]);
  });

  it("asks gh about the session's directory, not the main checkout", async () => {
    const stdout = await runHook("gh pr create --fill", { pr: OPEN_PR, projectDir: tempDir() });

    expect(contextOf(stdout)).toContain("PR #83");
  });

  it("stays silent only while the PR's current head has a board", async () => {
    const cwd = tempDir();
    await saveBoard(cwd);

    expect(await runHook("gh pr create --fill", { pr: OPEN_PR, cwd })).toBe("");
    const moved = { ...OPEN_PR, headRefOid: "def456" };
    expect(contextOf(await runHook("gh pr create --fill", { pr: moved, cwd }))).toContain("def456");
  });

  it.each([
    ["without a pull request", null],
    ["for another pull request", 7],
  ])("asks for a new board when the one at the head was made %s", async (_name, prNumber) => {
    const cwd = tempDir();
    await saveBoard(cwd, prNumber);
    expect(contextOf(await runHook("gh pr create", { pr: OPEN_PR, cwd }))).toContain("PR #83");

    await saveBoard(cwd);

    expect(await runHook("gh pr create", { pr: OPEN_PR, cwd })).toBe("");
  });

  it.each(["{}", "not json"])("asks for a new board when the saved one is %j", async (text) => {
    const cwd = tempDir();
    writeFileSync(await saveBoard(cwd), text);

    expect(contextOf(await runHook("gh pr create", { pr: OPEN_PR, cwd }))).toContain("PR #83");
  });

  it("finds a board saved where the session started", async () => {
    const projectDir = tempDir();
    await saveBoard(projectDir);

    expect(await runHook("gh pr create --fill", { pr: OPEN_PR, projectDir })).toBe("");
  });

  it("finds a board saved in another worktree of the repository", async () => {
    const root = tempDir();
    const main = path.join(root, "main");
    const worktree = path.join(root, "worktree");
    git(root, "init", "--quiet", main);
    const identity = ["-c", "user.name=T", "-c", "user.email=t@example.com"];
    const commit = ["commit", "--quiet", "--allow-empty", "--no-gpg-sign", "-m", "Start"];
    git(main, ...identity, ...commit);
    git(main, "worktree", "add", "--quiet", worktree);
    expect(contextOf(await runHook("gh pr create", { pr: OPEN_PR, cwd: worktree }))).toContain(
      "PR #83",
    );

    await saveBoard(main);

    expect(await runHook("gh pr create", { pr: OPEN_PR, cwd: worktree })).toBe("");
  });

  it.each([[[]], [["unknown"]], [["pr-create", "extra"]]])(
    "fails for the arguments %j",
    async (args) => {
      const errors: Array<string> = [];
      const code = await runCli(["hook", ...args], { stderr: (text) => errors.push(text) });

      expect(code).toBe(1);
      expect(errors.join("\n")).toContain("behavvy hook pr-create");
    },
  );
});
