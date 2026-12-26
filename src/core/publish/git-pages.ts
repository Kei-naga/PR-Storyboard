import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { removeWorktreeAdminDir } from "../analyze/worktree.js";
import { parseRepoSlug } from "../ports/index.js";
import {
  type GitHubPagesInput,
  type PublishedBoard,
  publishToGitHubPages,
  verifyPublishableBoard,
} from "./targets.js";

const execFileAsync = promisify(execFile);
const PUSH_ATTEMPTS = 3;
const SAFE_REMOTE = /^[A-Za-z0-9][\w.-]*$/;
const SAFE_BRANCH = /^[A-Za-z0-9][\w./-]*$/;

// The Pages worktree holds no source, so the repository's hooks (lint-staged, pre-push) cannot
// run there and must not block the publish.
const PAGES_GIT_CONFIG: ReadonlyArray<string> = [
  "-c",
  "core.hooksPath=",
  "-c",
  "core.fsmonitor=false",
  "-c",
  "submodule.recurse=false",
];

/** Runs git with `args` in `cwd` and resolves to its stdout. */
export type GitRunner = (args: ReadonlyArray<string>, cwd: string) => Promise<string>;

export const runGit: GitRunner = async (args, cwd) => {
  const { stdout } = await execFileAsync("git", [...PAGES_GIT_CONFIG, ...args], {
    cwd,
    encoding: "utf8",
  });
  return stdout;
};

export interface PushToGitHubPagesInput extends Omit<GitHubPagesInput, "siteDir" | "baseUrl"> {
  /** A clone of the repository whose remote receives the Pages branch. */
  repoDir: string;
  baseUrl?: string;
  remote?: string;
  branch?: string;
  git?: GitRunner;
}

export interface PushedBoard extends PublishedBoard {
  /** The Pages commit, or undefined when the branch already held this board. */
  commit?: string;
}

/** The default Pages URL of a repository: `https://<owner>.github.io/<name>/`. */
export function defaultGitHubPagesUrl(repo: string): string {
  const { owner, name } = parseRepoSlug(repo);
  return `https://${owner.toLowerCase()}.github.io/${name}/`;
}

function checkedRemoteAndBranch(remote: string, branch: string): void {
  if (!SAFE_REMOTE.test(remote)) {
    throw new RangeError(`Unsafe git remote name "${remote}".`);
  }
  if (!SAFE_BRANCH.test(branch) || branch.includes("..") || branch.endsWith("/")) {
    throw new RangeError(`Unsafe Pages branch name "${branch}".`);
  }
}

async function remoteBranchExists(
  git: GitRunner,
  repoDir: string,
  remote: string,
  branch: string,
): Promise<boolean> {
  const heads = await git(["ls-remote", "--heads", remote, `refs/heads/${branch}`], repoDir);
  return heads.trim().length > 0;
}

/**
 * Commits the board to the Pages branch from a throwaway worktree and pushes it, starting the
 * branch when it does not exist. A push that loses a race starts again from the new remote tip.
 */
export async function pushToGitHubPages(input: PushToGitHubPagesInput): Promise<PushedBoard> {
  const git = input.git ?? runGit;
  const remote = input.remote ?? "origin";
  const branch = input.branch ?? "gh-pages";
  checkedRemoteAndBranch(remote, branch);
  const { repo, headSha, pullRequest } = verifyPublishableBoard(input.board).facts.change;
  const baseUrl = input.baseUrl ?? defaultGitHubPagesUrl(repo);
  // Unique per call, so a retry or a concurrent publish never meets a branch it did not start.
  const orphan = `behavvy-pages-${randomUUID()}`;
  let siteDir: string | undefined;
  let worktreeAdded = false;
  let orphanStarted = false;
  try {
    siteDir = await mkdtemp(path.join(os.tmpdir(), "behavvy-pages-"));
    await git(["worktree", "add", "--detach", "--no-checkout", siteDir], input.repoDir);
    worktreeAdded = true;
    for (let attempt = 1; ; attempt += 1) {
      if (await remoteBranchExists(git, input.repoDir, remote, branch)) {
        await git(["fetch", remote, `refs/heads/${branch}`], siteDir);
        await git(["checkout", "--detach", "--force", "FETCH_HEAD"], siteDir);
      } else {
        if (orphanStarted) {
          // Leave the orphan of the lost attempt before starting it again from nothing.
          await git(["checkout", "--detach", "--force"], siteDir);
          await git(["branch", "-D", orphan], siteDir);
        }
        // The worktree starts from the current commit; an orphan keeps source out of Pages.
        await git(["checkout", "--orphan", orphan], siteDir);
        orphanStarted = true;
        await git(["rm", "-r", "-f", "--quiet", "--cached", "--ignore-unmatch", "."], siteDir);
      }
      await git(["clean", "-fdx"], siteDir);
      const published = await publishToGitHubPages({ ...input, siteDir, baseUrl });
      await git(["add", "--all"], siteDir);
      if ((await git(["status", "--porcelain"], siteDir)).trim().length === 0) {
        return published;
      }
      await git(
        ["commit", "--quiet", "-m", `Publish the board of #${pullRequest.number} at ${headSha}`],
        siteDir,
      );
      try {
        await git(["push", "--quiet", remote, `HEAD:refs/heads/${branch}`], siteDir);
      } catch (error) {
        if (attempt >= PUSH_ATTEMPTS) throw error;
        continue;
      }
      const commit = (await git(["rev-parse", "HEAD"], siteDir)).trim();
      return { ...published, commit };
    }
  } finally {
    if (siteDir !== undefined) {
      const dir = siteDir;
      if (worktreeAdded) {
        await git(["worktree", "remove", "--force", dir], input.repoDir).catch(() =>
          removeWorktreeAdminDir(dir, input.repoDir),
        );
      }
      await rm(dir, { recursive: true, force: true });
    }
    await git(["branch", "-D", orphan], input.repoDir).catch(() => undefined);
  }
}
