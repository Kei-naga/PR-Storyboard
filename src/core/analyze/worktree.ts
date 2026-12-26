import { execFile } from "node:child_process";
import { mkdtemp, readFile, realpath, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { PrData } from "../schemas/index.js";
import type { RepoFileSnapshot } from "./dependency-graph.js";
import { collect } from "./languages.js";
import type { FileContentPair } from "./public-api.js";

const execFileAsync = promisify(execFile);

const GIT_SHA_PATTERN = /^[0-9a-f]{7,40}$/i;
const MAX_SOURCE_FILE_BYTES = 512 * 1024;
const MAX_REPO_FILES = 2_000;

const SOURCE_FILE_EXTENSIONS: ReadonlySet<string> = new Set(
  collect((language) => language.repositoryExtensions ?? language.extensions).map(
    (extension) => `.${extension}`,
  ),
);

/** Whether the repository-wide analysis reads the file even when the PR leaves it alone. */
export function isRepositorySource(filePath: string): boolean {
  return SOURCE_FILE_EXTENSIONS.has(path.extname(filePath).toLowerCase());
}

export interface ReadOnlyWorktreeHandle {
  readonly rootDir: string;
  listFiles(): Promise<Array<string>>;
  readFile(relPath: string): Promise<string | undefined>;
  readFileAtRef(refSha: string, relPath: string): Promise<string | undefined>;
}

export interface RepoAnalysisSnapshot {
  /** Every file tracked at head that the repository does not ignore, whether or not it was read. */
  trackedFiles: ReadonlyArray<string>;
  repoFiles: ReadonlyArray<RepoFileSnapshot>;
  changedFilePairs: ReadonlyArray<FileContentPair>;
  /**
   * The readable base content of every file the PR changed, noise included, at its base path.
   * Absent when the base commit is not available.
   */
  baseFiles?: ReadonlyArray<RepoFileSnapshot>;
}

export function validateGitSha(sha: string): string {
  const trimmed = sha.trim();
  if (!GIT_SHA_PATTERN.test(trimmed)) {
    throw new RangeError(`Invalid git SHA "${sha}": expected 7-40 hexadecimal characters.`);
  }
  return trimmed;
}

export function assertSafeRelativePath(rawPath: string): string {
  if (rawPath.includes("\0")) {
    throw new RangeError(`Invalid relative path containing NUL byte.`);
  }
  const normalized = rawPath.replaceAll("\\", "/").replace(/^(?:\.\/)+/, "");
  if (normalized.length === 0 || normalized.startsWith("/") || /^[A-Za-z]:/.test(normalized)) {
    throw new RangeError(`Path "${rawPath}" must be relative to the repository root.`);
  }
  const segments = normalized.split("/");
  if (segments.some((seg) => seg === "" || seg === "." || seg === "..")) {
    throw new RangeError(`Path "${rawPath}" contains forbidden traversal segments.`);
  }
  return normalized;
}

// Disable git hooks, fsmonitor, and recursive submodules when inspecting untrusted PR refs.
export const SAFE_GIT_CONFIG_ARGS: ReadonlyArray<string> = [
  "-c",
  "core.hooksPath=",
  "-c",
  "core.fsmonitor=false",
  "-c",
  "submodule.recurse=false",
];

async function runGit(args: ReadonlyArray<string>, cwd: string): Promise<string> {
  const { stdout } = await execFileAsync("git", [...SAFE_GIT_CONFIG_ARGS, ...args], {
    cwd,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
  });
  return stdout;
}

async function runGitBuffer(
  args: ReadonlyArray<string>,
  cwd: string,
  maxBuffer: number,
): Promise<Buffer> {
  const { stdout } = await execFileAsync("git", [...SAFE_GIT_CONFIG_ARGS, ...args], {
    cwd,
    encoding: "buffer",
    maxBuffer,
  });
  return stdout;
}

async function hasGitCommit(repoDir: string, sha: string): Promise<boolean> {
  try {
    const validSha = validateGitSha(sha);
    await runGit(["cat-file", "-e", `${validSha}^{commit}`], repoDir);
    return true;
  } catch {
    return false;
  }
}

export async function removeWorktreeAdminDir(worktreeDir: string, repoDir: string): Promise<void> {
  // Remove only this disposable worktree's own admin directory under <commonGitDir>/worktrees/
  // rather than running repo-wide `git worktree prune`, which could drop unrelated user worktrees.
  try {
    const dotGitText = await readFile(path.join(worktreeDir, ".git"), "utf8");
    const match = /^gitdir:\s*(.+)$/m.exec(dotGitText.trim());
    if (!match?.[1]) {
      return;
    }
    const adminDir = path.resolve(worktreeDir, match[1].trim());
    const commonDirRaw = await runGit(["rev-parse", "--git-common-dir"], repoDir);
    const worktreesAdminRoot = await realpath(
      path.join(path.resolve(repoDir, commonDirRaw.trim()), "worktrees"),
    );
    const realAdminDir = await realpath(adminDir);
    const rel = path.relative(worktreesAdminRoot, realAdminDir);
    if (rel.length === 0 || rel.startsWith("..") || path.isAbsolute(rel)) {
      return;
    }
    await rm(realAdminDir, { recursive: true, force: true });
  } catch {
    // Ignore fallback cleanup errors if admin metadata is already absent.
  }
}

export async function withReadOnlyWorktree<T>(
  repoDir: string,
  headSha: string,
  fn: (handle: ReadOnlyWorktreeHandle) => Promise<T>,
): Promise<T> {
  const validHead = validateGitSha(headSha);
  const resolvedRepoDir = path.resolve(repoDir);
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), "behavvy-wt-"));
  const worktreeDir = path.join(tempRoot, "head");
  let worktreeAdded = false;

  try {
    await runGit(["worktree", "add", "--detach", worktreeDir, validHead], resolvedRepoDir);
    worktreeAdded = true;
    const realWorktreeRoot = await realpath(worktreeDir);

    const handle: ReadOnlyWorktreeHandle = {
      rootDir: realWorktreeRoot,
      async listFiles(): Promise<Array<string>> {
        const raw = await runGit(["ls-files", "-z"], realWorktreeRoot);
        return raw.split("\0").filter((entry) => entry.length > 0);
      },
      async readFile(relPath: string): Promise<string | undefined> {
        const safeRel = assertSafeRelativePath(relPath);
        const candidate = path.resolve(realWorktreeRoot, safeRel);
        let realTarget: string;
        try {
          realTarget = await realpath(candidate);
        } catch {
          return undefined;
        }
        const relCheck = path.relative(realWorktreeRoot, realTarget);
        if (relCheck.startsWith("..") || path.isAbsolute(relCheck)) {
          // Skip symlinks pointing outside the worktree instead of aborting deep analysis.
          return undefined;
        }
        const info = await stat(realTarget);
        if (!info.isFile() || info.size > MAX_SOURCE_FILE_BYTES) {
          return undefined;
        }
        const buf = await readFile(realTarget);
        if (buf.includes(0)) {
          return undefined;
        }
        return buf.toString("utf8");
      },
      async readFileAtRef(refSha: string, relPath: string): Promise<string | undefined> {
        const validRef = validateGitSha(refSha);
        const safeRel = assertSafeRelativePath(relPath);
        const spec = `${validRef}:${safeRel}`;
        try {
          const sizeRaw = await runGit(["cat-file", "-s", spec], resolvedRepoDir);
          const size = Number(sizeRaw.trim());
          if (!Number.isFinite(size) || size > MAX_SOURCE_FILE_BYTES) {
            return undefined;
          }
          const buf = await runGitBuffer(
            ["show", spec],
            resolvedRepoDir,
            MAX_SOURCE_FILE_BYTES + 1024,
          );
          if (buf.byteLength > MAX_SOURCE_FILE_BYTES || buf.includes(0)) {
            return undefined;
          }
          return buf.toString("utf8");
        } catch {
          return undefined;
        }
      },
    };

    return await fn(handle);
  } finally {
    if (worktreeAdded) {
      try {
        await runGit(["worktree", "remove", "--force", worktreeDir], resolvedRepoDir);
      } catch {
        await removeWorktreeAdminDir(worktreeDir, resolvedRepoDir);
      }
    }
    await rm(tempRoot, { recursive: true, force: true });
  }
}

export function selectCandidateRepoFiles(
  trackedFiles: ReadonlyArray<string>,
  includedChangedPaths: ReadonlySet<string>,
  maxRepoFiles: number = MAX_REPO_FILES,
): Array<string> {
  const changedTracked: Array<string> = [];
  const extraSources: Array<string> = [];
  for (const filePath of trackedFiles) {
    if (includedChangedPaths.has(filePath)) {
      changedTracked.push(filePath);
    } else if (isRepositorySource(filePath)) {
      extraSources.push(filePath);
    }
  }
  const extraLimit = Math.max(0, maxRepoFiles - changedTracked.length);
  return [...changedTracked, ...extraSources.slice(0, extraLimit)];
}

export async function tryLoadRepoAnalysisSnapshotFromGit(
  repoDir: string,
  pr: PrData,
  includedChangedPaths: ReadonlySet<string>,
  isIgnored: (filePath: string) => boolean,
): Promise<RepoAnalysisSnapshot | undefined> {
  if (!(await hasGitCommit(repoDir, pr.headSha))) {
    return undefined;
  }
  const hasBase = await hasGitCommit(repoDir, pr.baseSha);

  try {
    return await withReadOnlyWorktree(repoDir, pr.headSha, async (wt) => {
      const trackedFiles = (await wt.listFiles()).filter((filePath) => !isIgnored(filePath));
      const candidateFiles = selectCandidateRepoFiles(trackedFiles, includedChangedPaths);

      const repoFiles: Array<RepoFileSnapshot> = [];
      const headContentByPath = new Map<string, string>();
      for (const filePath of candidateFiles) {
        const content = await wt.readFile(filePath);
        if (content !== undefined) {
          repoFiles.push({ path: filePath, content });
          headContentByPath.set(filePath, content);
        }
      }

      const baseFiles: Array<RepoFileSnapshot> = [];
      const baseContentByPath = new Map<string, string>();
      if (hasBase) {
        for (const file of pr.files) {
          if (file.status === "added") {
            continue;
          }
          const basePath = file.previousPath ?? file.path;
          const content = await wt.readFileAtRef(pr.baseSha, basePath);
          if (content !== undefined) {
            baseFiles.push({ path: basePath, content });
            baseContentByPath.set(file.path, content);
          }
        }
      }

      const changedFilePairs: Array<FileContentPair> = [];
      for (const file of pr.files) {
        if (!includedChangedPaths.has(file.path)) {
          continue;
        }
        const headContent =
          file.status === "deleted"
            ? ""
            : (headContentByPath.get(file.path) ?? (await wt.readFile(file.path)));
        const baseContent = file.status === "added" ? "" : baseContentByPath.get(file.path);

        changedFilePairs.push({
          path: file.path,
          status: file.status,
          ...(file.previousPath !== undefined ? { previousPath: file.previousPath } : {}),
          ...(baseContent !== undefined ? { baseContent } : {}),
          ...(headContent !== undefined ? { headContent } : {}),
          ...(file.patch !== undefined ? { patch: file.patch } : {}),
        });
      }

      return { trackedFiles, repoFiles, changedFilePairs, ...(hasBase ? { baseFiles } : {}) };
    });
  } catch {
    return undefined;
  }
}
