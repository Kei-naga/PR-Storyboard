import path from "node:path";
import type { Board, FactsChange } from "../schemas/index.js";
import { parseRepoSlug } from "./scm.js";

const SAFE_SHA_PATTERN = /^[A-Za-z0-9_-]+$/;

/** A pull request's board is found by its number and head; any other change's, by both ends. */
export type BoardKey = { repo: string; sha: string } & ({ prNumber: number } | { baseSha: string });

export function boardKeyOf(change: FactsChange): BoardKey {
  const { repo, headSha: sha, baseSha, pullRequest } = change;
  return pullRequest === undefined
    ? { repo, sha, baseSha }
    : { repo, sha, prNumber: pullRequest.number };
}

export interface SavedBoardPaths {
  boardPath: string;
  htmlPath: string;
}

export interface BoardStore {
  saveBoard(key: BoardKey, board: Board, html: string): Promise<SavedBoardPaths>;
  loadBoard(key: BoardKey): Promise<Board | null>;
  loadBoardHtml(key: BoardKey): Promise<string | null>;
}

export function validateBoardKey(key: BoardKey): void {
  parseRepoSlug(key.repo);
  if ("prNumber" in key && (!Number.isInteger(key.prNumber) || key.prNumber < 1)) {
    throw new RangeError(`Invalid pull request number: ${String(key.prNumber)}`);
  }
  for (const sha of "prNumber" in key ? [key.sha] : [key.baseSha, key.sha]) {
    if (!SAFE_SHA_PATTERN.test(sha)) {
      throw new RangeError(`Unsafe commit SHA "${sha}" cannot be used in storage keys or paths.`);
    }
  }
}

export function resolveArtifactDir(baseDir: string, key: BoardKey): string {
  validateBoardKey(key);
  const { owner, name } = parseRepoSlug(key.repo);
  // Normalize repo segments to lowercase so on-disk paths match InMemoryBoardStore
  // and GitHub's case-insensitive repository slugs even on case-sensitive filesystems.
  // A safe SHA has no dot, so a range never meets another range or a pull request's directory.
  const change = "prNumber" in key ? `${key.prNumber}-${key.sha}` : `${key.baseSha}..${key.sha}`;
  return path.join(baseDir, owner.toLowerCase(), name.toLowerCase(), change);
}
