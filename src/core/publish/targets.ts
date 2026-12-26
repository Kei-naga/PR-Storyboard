import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { boardKeyOf, changeSegment, validateBoardKey } from "../ports/index.js";
import { type BoardLanguage, escapeHtml, isSafeHttpUrl, renderBoardHtml } from "../render/index.js";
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

export interface GitHubPagesInput {
  board: Board;
  language?: BoardLanguage;
  /** A checkout of the branch GitHub Pages serves. */
  siteDir: string;
  /** The Pages site root, e.g. `https://owner.github.io/repo/`. */
  baseUrl: string;
}

export interface ActionsArtifactInput {
  board: Board;
  html: string;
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

/** The page of a pull request, which opens the board published last for it. */
function renderEntryPage(change: PublishableBoard["facts"]["change"], to: string): string {
  const title = escapeHtml(`${change.repo}#${change.pullRequest.number}`);
  const href = escapeHtml(to);
  return `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta http-equiv="refresh" content="0; url=${href}">
  <title>Behavvy: ${title}</title>
</head>
<body>
  <p><a href="${href}">${title}</a></p>
</body>
</html>
`;
}

/**
 * Places the board at `changes/<base>..<head>/` of a Pages checkout, where boards of other changes
 * leave it alone, and points `pr-<number>/` at it (ADR-0047).
 */
export async function publishToGitHubPages(input: GitHubPagesInput): Promise<PublishedBoard> {
  const board = verifyPublishableBoard(input.board);
  if (!isSafeHttpUrl(input.baseUrl) || new URL(input.baseUrl).protocol !== "https:") {
    throw new RangeError(`GitHub Pages base URL must be an https URL: "${input.baseUrl}".`);
  }
  const base = input.baseUrl.endsWith("/") ? input.baseUrl : `${input.baseUrl}/`;
  const { change } = board.facts;
  const boardSegment = `changes/${changeSegment(boardKeyOf(change))}/`;
  const entrySegment = `pr-${change.pullRequest.number}/`;
  // Relative links keep working when the site is served from another domain or path.
  const html = renderBoardHtml(board, {
    latestUrl: `../../${entrySegment}`,
    ...(input.language !== undefined ? { language: input.language } : {}),
  });
  const files = await writeBoardFiles(path.join(input.siteDir, boardSegment), board, html);
  const entryDir = path.join(input.siteDir, entrySegment);
  const entryPath = path.join(entryDir, "index.html");
  await mkdir(entryDir, { recursive: true });
  await writeFile(entryPath, renderEntryPage(change, `../${boardSegment}`), "utf8");
  // Before ADR-0047 the board itself was here, and its data would now contradict the page.
  await rm(path.join(entryDir, "board.json"), { force: true });
  // Without it Pages runs Jekyll, which drops files and delays the deploy for nothing.
  const noJekyll = path.join(input.siteDir, ".nojekyll");
  await writeFile(noJekyll, "", "utf8");
  return {
    target: "github-pages",
    url: new URL(boardSegment, base).href,
    files: [...files, entryPath, noJekyll],
  };
}

/** Lays out the files of an Actions artifact; the workflow uploads the directory. */
export async function stageActionsArtifact(input: ActionsArtifactInput): Promise<PublishedBoard> {
  const board = verifyPublishableBoard(input.board);
  const files = await writeBoardFiles(input.outDir, board, input.html);
  return { target: "actions-artifact", files };
}
