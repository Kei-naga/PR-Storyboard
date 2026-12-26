import path from "node:path";
import type { Board, FactsChange } from "../schemas/index.js";
import { parseRepoSlug } from "./scm.js";

const SAFE_SHA_PATTERN = /^[A-Za-z0-9_-]+$/;

/** A change has one board, whether or not a pull request carries it (ADR-0047). */
export interface BoardKey {
  repo: string;
  baseSha: string;
  sha: string;
}

export function boardKeyOf({ repo, baseSha, headSha }: FactsChange): BoardKey {
  return { repo, baseSha, sha: headSha };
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
  for (const sha of [key.baseSha, key.sha]) {
    if (!SAFE_SHA_PATTERN.test(sha)) {
      throw new RangeError(`Unsafe commit SHA "${sha}" cannot be used in storage keys or paths.`);
    }
  }
}

/** The directory name of a change. A safe SHA has no dot, so two ranges never share a name. */
export function changeSegment(key: BoardKey): string {
  validateBoardKey(key);
  return `${key.baseSha}..${key.sha}`;
}

/** Where the changes of a repository are saved, one directory for each. */
export function resolveRepoDir(baseDir: string, repo: string): string {
  const { owner, name } = parseRepoSlug(repo);
  // Normalize repo segments to lowercase so on-disk paths match InMemoryBoardStore
  // and GitHub's case-insensitive repository slugs even on case-sensitive filesystems.
  return path.join(baseDir, owner.toLowerCase(), name.toLowerCase());
}

export function resolveArtifactDir(baseDir: string, key: BoardKey): string {
  return path.join(resolveRepoDir(baseDir, key.repo), changeSegment(key));
}
