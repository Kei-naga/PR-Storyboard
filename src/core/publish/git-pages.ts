import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { parseRepoSlug } from "../ports/index.js";
import { type GitHubPagesInput, type PublishedBoard, publishToGitHubPages } from "./targets.js";

const execFileAsync = promisify(execFile);
const PUSH_ATTEMPTS = 3;

/** Runs git with `args` in `cwd` and resolves to its stdout. */
export type GitRunner = (args: ReadonlyArray<string>, cwd: string) => Promise<string>;

export const runGit: GitRunner = async (args, cwd) => {
  const { stdout } = await execFileAsync("git", [...args], { cwd, encoding: "utf8" });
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
  const baseUrl = input.baseUrl ?? defaultGitHubPagesUrl(input.board.facts.pr.repo);
  const { number, headSha } = input.board.facts.pr;
  const orphan = `pr-storyboard-pages-${process.pid}`;
  const siteDir = await mkdtemp(path.join(os.tmpdir(), "pr-storyboard-pages-"));
  await git(["worktree", "add", "--detach", "--no-checkout", siteDir], input.repoDir);
  try {
    for (let attempt = 1; ; attempt += 1) {
      if (await remoteBranchExists(git, input.repoDir, remote, branch)) {
        await git(["fetch", remote, `refs/heads/${branch}`], siteDir);
        await git(["checkout", "--detach", "--force", "FETCH_HEAD"], siteDir);
        await git(["clean", "-fdx"], siteDir);
      } else {
        // The worktree starts from the current commit; an orphan keeps source out of Pages.
        await git(["checkout", "--orphan", orphan], siteDir);
        await git(["rm", "-r", "-f", "--quiet", "--ignore-unmatch", "."], siteDir);
        await git(["clean", "-fdx"], siteDir);
      }
      const published = await publishToGitHubPages({ ...input, siteDir, baseUrl });
      await git(["add", "--all"], siteDir);
      if ((await git(["status", "--porcelain"], siteDir)).trim().length === 0) {
        return published;
      }
      await git(
        ["commit", "--quiet", "-m", `Publish the board of #${number} at ${headSha}`],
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
    await git(["worktree", "remove", "--force", siteDir], input.repoDir).catch(() => undefined);
    await rm(siteDir, { recursive: true, force: true });
    await git(["worktree", "prune"], input.repoDir).catch(() => undefined);
    // Only exists when the branch was started here; the remote branch is the record.
    await git(["branch", "-D", orphan], input.repoDir).catch(() => undefined);
  }
}
