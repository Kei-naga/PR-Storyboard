import path from "node:path";
import type { Board } from "../schemas/index.js";
import { parseRepoSlug } from "./scm.js";

const SAFE_SHA_PATTERN = /^[A-Za-z0-9_-]+$/;

export interface BoardKey {
  repo: string;
  prNumber: number;
  sha: string;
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
  if (!Number.isInteger(key.prNumber) || key.prNumber < 1) {
    throw new RangeError(`Invalid pull request number: ${String(key.prNumber)}`);
  }
  if (!SAFE_SHA_PATTERN.test(key.sha)) {
    throw new RangeError(`Unsafe commit SHA "${key.sha}" cannot be used in storage keys or paths.`);
  }
}

export function resolveArtifactDir(baseDir: string, key: BoardKey): string {
  validateBoardKey(key);
  const { owner, name } = parseRepoSlug(key.repo);
  // Normalize repo segments to lowercase so on-disk paths match InMemoryBoardStore
  // and GitHub's case-insensitive repository slugs even on case-sensitive filesystems.
  return path.join(baseDir, owner.toLowerCase(), name.toLowerCase(), `${key.prNumber}-${key.sha}`);
}
