import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { parseRepoSlug, resolveArtifactDir } from "../../core/index.js";
import { runsGhPrCreate } from "./gh-pr-create.js";

/** Runs a program in `cwd` and returns its stdout; throws when it cannot run or fails. */
export type RunProgram = (program: "gh" | "git", args: Array<string>, cwd: string) => string;

const runProgram: RunProgram = (program, args, cwd) =>
  execFileSync(program, args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    timeout: 10_000,
  });

/** A shell command that an agent has just run, whichever client reported it. */
export interface FinishedCommand {
  commandLine: string;
  /** Where the agent is working: the pull request belongs to the branch checked out here. */
  cwd: string;
  /** Where the client started, and with it the MCP server that saves boards. */
  projectDir?: string;
}

const PR_URL = /^https:\/\/github\.com\/([^/\s]+\/[^/\s]+)\/pull\/\d+$/;

const OpenPullRequestSchema = z.object({
  number: z.number().int().min(1),
  url: z.string().regex(PR_URL),
  state: z.literal("OPEN"),
  headRefOid: z.string().regex(/^[0-9a-f]+$/i),
});

function openPullRequest(cwd: string, run: RunProgram) {
  try {
    const out = run("gh", ["pr", "view", "--json", "number,url,state,headRefOid"], cwd);
    const pr = OpenPullRequestSchema.parse(JSON.parse(out));
    const repo = PR_URL.exec(pr.url)?.[1] ?? "";
    parseRepoSlug(repo);
    return { ...pr, repo };
  } catch {
    return undefined;
  }
}

/**
 * The directories whose `.behavvy/` may hold the board. The MCP server keeps the directory it
 * started in while the agent moves between worktrees, so the board can be in any of them.
 */
function boardHomes({ cwd, projectDir }: FinishedCommand, run: RunProgram): Set<string> {
  const homes = new Set([cwd, ...(projectDir !== undefined ? [projectDir] : [])]);
  try {
    for (const line of run("git", ["worktree", "list", "--porcelain"], cwd).split(/\r?\n/)) {
      if (line.startsWith("worktree ")) homes.add(line.slice("worktree ".length));
    }
  } catch {
    // Without git, the directories the client named are all there is to search.
  }
  return homes;
}

/**
 * What to ask of an agent whose command has just opened a pull request, or undefined when there
 * is no open pull request or its head already has a board.
 */
export function suggestBoard(
  finished: FinishedCommand,
  run: RunProgram = runProgram,
): string | undefined {
  if (!runsGhPrCreate(finished.commandLine)) return undefined;
  const pr = openPullRequest(finished.cwd, run);
  if (pr === undefined) return undefined;

  const key = { repo: pr.repo, prNumber: pr.number, sha: pr.headRefOid };
  for (const home of boardHomes(finished, run)) {
    const boardDir = resolveArtifactDir(path.join(home, ".behavvy"), key);
    if (existsSync(path.join(boardDir, "board.json"))) return undefined;
  }

  return [
    `PR #${pr.number} (${pr.url}) was just opened at ${pr.headRefOid}.`,
    "Before you report back, write and publish its Behavvy board with what you know of this work, using the tools of the `behavvy` MCP server:",
    `1. start_board for pr=${pr.number}, then render_board with the change it returns, the narrative, and your model name.`,
    "2. publish_board for the same change, then give the user the board URL it returns.",
    "If the user said not to, or the MCP server is not available, say so instead.",
  ].join("\n");
}
