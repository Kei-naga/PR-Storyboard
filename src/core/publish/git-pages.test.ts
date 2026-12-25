import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Board } from "../schemas/index.js";
import { defaultGitHubPagesUrl, type GitRunner, pushToGitHubPages, runGit } from "./git-pages.js";

const tempDirs: Array<string> = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function git(cwd: string, ...args: Array<string>): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

/** A bare `origin` and a clone of it with one source commit on `main`. */
function repos(): { origin: string; clone: string } {
  const root = mkdtempSync(path.join(os.tmpdir(), "pr-storyboard-git-pages-"));
  tempDirs.push(root);
  const origin = path.join(root, "origin.git");
  const clone = path.join(root, "clone");
  git(root, "init", "--quiet", "--bare", "--initial-branch=main", origin);
  git(root, "clone", "--quiet", origin, clone);
  for (const [key, value] of [
    ["user.name", "Test"],
    ["user.email", "test@example.com"],
    ["commit.gpgsign", "false"],
  ]) {
    git(clone, "config", key ?? "", value ?? "");
  }
  mkdirSync(path.join(clone, "src"));
  writeFileSync(path.join(clone, "src", "app.ts"), "export {};\n");
  git(clone, "add", ".");
  git(clone, "commit", "--quiet", "-m", "Start");
  git(clone, "push", "--quiet", "origin", "HEAD:refs/heads/main");
  return { origin, clone };
}

function boardFor(prNumber: number, headSha: string): Board {
  return {
    schemaVersion: 3,
    generatedAt: "2026-12-20T00:00:00.000Z",
    generation: { mode: "manual", generator: "claude-code" },
    degraded: true,
    degradedReason: "No narrative was supplied.",
    facts: {
      schemaVersion: 3,
      change: {
        repo: "Example/App",
        pullRequest: {
          number: prNumber,
          title: "T",
          body: "",
        },
        baseSha: "a1",
        headSha,
      },
      files: [],
      verificationFiles: [],
      risks: [],
      coverage: {
        unjudged: [],
        repository: { depth: "head-and-base", sourcesRead: 1, sourcesTotal: 1 },
      },
      stats: {
        totalFiles: 0,
        includedFiles: 0,
        excludedFiles: 0,
        totalAdditions: 0,
        totalDeletions: 0,
        truncated: false,
      },
    },
    narrative: null,
  };
}

function pagesTree(origin: string): Array<string> {
  return git(origin, "ls-tree", "-r", "--name-only", "gh-pages").trim().split("\n").sort();
}

describe("pushToGitHubPages", () => {
  it("starts the Pages branch without the source tree and leaves no branch or worktree behind", async () => {
    const { origin, clone } = repos();

    const pushed = await pushToGitHubPages({
      board: boardFor(83, "b2"),
      html: "<p>83</p>",
      repoDir: clone,
    });

    expect(pushed.url).toBe("https://example.github.io/App/pr-83/");
    expect(pushed.commit).toBe(git(origin, "rev-parse", "gh-pages").trim());
    expect(pagesTree(origin)).toEqual([".nojekyll", "pr-83/board.json", "pr-83/index.html"]);
    expect(git(origin, "show", "gh-pages:pr-83/index.html")).toBe("<p>83</p>");
    expect(git(origin, "rev-list", "--count", "gh-pages").trim()).toBe("1");
    expect(git(clone, "branch", "--list").trim()).toBe("* main");
    expect(git(clone, "worktree", "list").trim().split("\n")).toHaveLength(1);
  });

  it("adds boards of other pull requests, replaces an older push, and skips an unchanged board", async () => {
    const { origin, clone } = repos();
    await pushToGitHubPages({ board: boardFor(7, "s1"), html: "seven", repoDir: clone });
    await pushToGitHubPages({ board: boardFor(83, "old"), html: "old", repoDir: clone });
    await pushToGitHubPages({ board: boardFor(83, "new"), html: "new", repoDir: clone });

    const again = await pushToGitHubPages({
      board: boardFor(83, "new"),
      html: "new",
      repoDir: clone,
    });

    expect(again.commit).toBeUndefined();
    expect(git(origin, "show", "gh-pages:pr-83/index.html")).toBe("new");
    expect(git(origin, "show", "gh-pages:pr-7/index.html")).toBe("seven");
    expect(git(origin, "rev-list", "--count", "gh-pages").trim()).toBe("3");
  });

  it("starts again from the new tip when another push lands first", async () => {
    const { origin, clone } = repos();
    await pushToGitHubPages({ board: boardFor(7, "s1"), html: "seven", repoDir: clone });
    let raced = false;
    const racingGit: GitRunner = async (args, cwd) => {
      if (args[0] === "push" && !raced) {
        raced = true;
        await pushToGitHubPages({ board: boardFor(9, "s9"), html: "nine", repoDir: clone });
      }
      return runGit(args, cwd);
    };

    await pushToGitHubPages({
      board: boardFor(83, "b2"),
      html: "83",
      repoDir: clone,
      git: racingGit,
    });

    expect(pagesTree(origin)).toEqual([
      ".nojekyll",
      "pr-7/board.json",
      "pr-7/index.html",
      "pr-83/board.json",
      "pr-83/index.html",
      "pr-9/board.json",
      "pr-9/index.html",
    ]);
  });
});

describe("defaultGitHubPagesUrl", () => {
  it("lowercases the owner host and keeps the repository path", () => {
    expect(defaultGitHubPagesUrl("Kei-naga/PR-Storyboard")).toBe(
      "https://kei-naga.github.io/PR-Storyboard/",
    );
  });
});

describe("pushToGitHubPages, when git gets in the way", () => {
  it("starts the branch again when the first push fails before the branch exists", async () => {
    const { origin, clone } = repos();
    let failed = false;
    const flakyGit: GitRunner = async (args, cwd) => {
      if (args[0] === "push" && !failed) {
        failed = true;
        throw new Error("remote hung up");
      }
      return runGit(args, cwd);
    };

    await pushToGitHubPages({
      board: boardFor(83, "b2"),
      html: "83",
      repoDir: clone,
      git: flakyGit,
    });

    expect(failed).toBe(true);
    expect(pagesTree(origin)).toEqual([".nojekyll", "pr-83/board.json", "pr-83/index.html"]);
    expect(git(clone, "branch", "--list").trim()).toBe("* main");
  });

  it("publishes even when the repository's hooks would reject the commit or the push", async () => {
    const { origin, clone } = repos();
    const hooks = path.join(clone, ".git", "hooks");
    for (const hook of ["pre-commit", "commit-msg", "pre-push"]) {
      writeFileSync(path.join(hooks, hook), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    }

    await pushToGitHubPages({ board: boardFor(83, "b2"), html: "83", repoDir: clone });

    expect(git(origin, "show", "gh-pages:pr-83/index.html")).toBe("83");
  });

  it.each([
    [{ remote: "--upload-pack=touch x" }, /Unsafe git remote/],
    [{ branch: "-delete" }, /Unsafe Pages branch/],
    [{ branch: "a..b" }, /Unsafe Pages branch/],
    [{ branch: "pages*" }, /Unsafe Pages branch/],
  ])("refuses %j before running git", async (option, message) => {
    const calls: Array<ReadonlyArray<string>> = [];
    const recording: GitRunner = async (args, cwd) => {
      calls.push(args);
      return runGit(args, cwd);
    };

    await expect(
      pushToGitHubPages({
        board: boardFor(1, "a"),
        html: "",
        repoDir: ".",
        git: recording,
        ...option,
      }),
    ).rejects.toThrow(message);
    expect(calls).toEqual([]);
  });
});
