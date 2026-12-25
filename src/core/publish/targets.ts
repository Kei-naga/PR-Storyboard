import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { boardKeyOf, validateBoardKey } from "../ports/index.js";
import { isSafeHttpUrl } from "../render/index.js";
import {
  type Board,
  BoardSchema,
  type Facts,
  type FactsChange,
  type PullRequestMeta,
} from "../schemas/index.js";
import { validateNarrative } from "../validate/index.js";

export type PublishTarget = "github-pages" | "actions-artifact";

export interface PublishedBoard {
  target: PublishTarget;
  /** Where readers open the board; absent when the target has no stable URL of its own. */
  url?: string;
  files: Array<string>;
}

export interface PublishInput {
  board: Board;
  html: string;
}

export interface GitHubPagesInput extends PublishInput {
  /** A checkout of the branch GitHub Pages serves. */
  siteDir: string;
  /** The Pages site root, e.g. `https://owner.github.io/repo/`. */
  baseUrl: string;
}

export interface ActionsArtifactInput extends PublishInput {
  outDir: string;
}

/** A board of a pull request, the only kind that has somewhere to be published. */
export type PublishableBoard = Board & {
  facts: Facts & { change: FactsChange & { pullRequest: PullRequestMeta } };
};

function hasPullRequest(board: Board): board is PublishableBoard {
  return board.facts.change.pullRequest !== undefined;
}

/**
 * Checks a board read back from disk as untrusted (ADR-0003): its shape, a key that is safe in
 * paths and comments, a pull request it belongs to, and a narrative that still passes validation
 * against its own facts.
 */
export function verifyPublishableBoard(board: unknown): PublishableBoard {
  const parsed = BoardSchema.parse(board);
  validateBoardKey(boardKeyOf(parsed.facts.change));
  if (!hasPullRequest(parsed)) {
    throw new RangeError(
      "Only the board of a pull request can be published; this one describes a change without one.",
    );
  }
  if (parsed.narrative === null) {
    if (!parsed.degraded) {
      throw new RangeError("A board without a narrative must be marked degraded.");
    }
    return parsed;
  }
  if (parsed.degraded || parsed.facts.stats.truncated) {
    throw new RangeError("A degraded board or a truncated PR must not carry a narrative.");
  }
  const checked = validateNarrative(parsed.narrative, parsed.facts);
  if (!checked.ok) {
    throw new RangeError(
      `The board's narrative does not hold against its facts: ${JSON.stringify(checked.issues)}`,
    );
  }
  return parsed;
}

async function writeBoardFiles(dir: string, board: Board, html: string): Promise<Array<string>> {
  const htmlPath = path.join(dir, "index.html");
  const boardPath = path.join(dir, "board.json");
  await mkdir(dir, { recursive: true });
  await Promise.all([
    writeFile(htmlPath, html, "utf8"),
    writeFile(boardPath, `${JSON.stringify(board, null, 2)}\n`, "utf8"),
  ]);
  return [htmlPath, boardPath];
}

/** Places the board at `pr-<number>/` of a Pages checkout, replacing the board of an older push. */
export async function publishToGitHubPages(input: GitHubPagesInput): Promise<PublishedBoard> {
  const board = verifyPublishableBoard(input.board);
  if (!isSafeHttpUrl(input.baseUrl) || new URL(input.baseUrl).protocol !== "https:") {
    throw new RangeError(`GitHub Pages base URL must be an https URL: "${input.baseUrl}".`);
  }
  const base = input.baseUrl.endsWith("/") ? input.baseUrl : `${input.baseUrl}/`;
  const segment = `pr-${board.facts.change.pullRequest.number}`;
  const files = await writeBoardFiles(path.join(input.siteDir, segment), board, input.html);
  // Without it Pages runs Jekyll, which drops files and delays the deploy for nothing.
  const noJekyll = path.join(input.siteDir, ".nojekyll");
  await writeFile(noJekyll, "", "utf8");
  return {
    target: "github-pages",
    url: new URL(`${segment}/`, base).href,
    files: [...files, noJekyll],
  };
}

/** Lays out the files of an Actions artifact; the workflow uploads the directory. */
export async function stageActionsArtifact(input: ActionsArtifactInput): Promise<PublishedBoard> {
  const board = verifyPublishableBoard(input.board);
  const files = await writeBoardFiles(input.outDir, board, input.html);
  return { target: "actions-artifact", files };
}
