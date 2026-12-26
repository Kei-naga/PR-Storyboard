import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import {
  assertSafeRelativePath,
  removeWorktreeAdminDir,
  selectCandidateRepoFiles,
  tryLoadRepoAnalysisSnapshotFromGit,
  validateGitSha,
  withReadOnlyWorktree,
} from "./worktree.js";

const execFileAsync = promisify(execFile);

async function git(args: ReadonlyArray<string>, cwd: string): Promise<string> {
  const { stdout } = await execFileAsync("git", [...args], { cwd, encoding: "utf8" });
  return stdout.trim();
}

const nothingIgnored = () => false;

describe("disposable read-only git worktree", () => {
  const tempDirs: Array<string> = [];

  afterEach(async () => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop() as string;
      await rm(dir, { recursive: true, force: true });
    }
  });

  async function createSampleRepo(): Promise<{
    repoDir: string;
    baseSha: string;
    headSha: string;
  }> {
    const repoDir = await mkdtemp(path.join(os.tmpdir(), "pr-storyboard-test-repo-"));
    tempDirs.push(repoDir);

    await git(["init", "-b", "main"], repoDir);
    await git(["config", "user.email", "test@example.com"], repoDir);
    await git(["config", "user.name", "Test User"], repoDir);

    await mkdir(path.join(repoDir, "src", "api"), { recursive: true });
    await mkdir(path.join(repoDir, "src", "auth"), { recursive: true });

    await writeFile(
      path.join(repoDir, "src", "auth", "token.ts"),
      "export function verify(token: string): boolean { return token.length > 0; }\n",
      "utf8",
    );
    await writeFile(
      path.join(repoDir, "src", "api", "handler.ts"),
      'import { verify } from "../auth/token.js";\nexport function handle(t: string): boolean { return verify(t); }\n',
      "utf8",
    );
    await git(["add", "."], repoDir);
    await git(["commit", "-m", "base commit"], repoDir);
    const baseSha = await git(["rev-parse", "HEAD"], repoDir);

    await git(["checkout", "-b", "feat/update"], repoDir);
    await writeFile(
      path.join(repoDir, "src", "api", "handler.ts"),
      'import { verify } from "../auth/token.js";\nexport function handle(t: string, strict: boolean): boolean { return strict && verify(t); }\n',
      "utf8",
    );
    await git(["add", "."], repoDir);
    await git(["commit", "-m", "head commit"], repoDir);
    const headSha = await git(["rev-parse", "HEAD"], repoDir);

    // Switch back to main and leave an uncommitted dirty edit to prove worktree does not touch it
    await git(["checkout", "main"], repoDir);
    await writeFile(
      path.join(repoDir, "src", "api", "handler.ts"),
      "// DIRTY LOCAL EDIT THAT MUST STAY UNTOUCHED\n",
      "utf8",
    );

    return { repoDir, baseSha, headSha };
  }

  it("reads headSha in a disposable worktree without touching user working tree and cleans up on return or error", async () => {
    const { repoDir, baseSha, headSha } = await createSampleRepo();

    let capturedWorktreeRoot = "";
    const result = await withReadOnlyWorktree(repoDir, headSha, async (wt) => {
      capturedWorktreeRoot = wt.rootDir;
      expect(existsSync(wt.rootDir)).toBe(true);
      const files = await wt.listFiles();
      expect(files).toEqual(["src/api/handler.ts", "src/auth/token.ts"]);
      const headHandler = await wt.readFile("src/api/handler.ts");
      const baseHandler = await wt.readFileAtRef(baseSha, "src/api/handler.ts");
      return { headHandler, baseHandler };
    });

    expect(result.headHandler).toContain("strict: boolean");
    expect(result.baseHandler).not.toContain("strict: boolean");
    expect(existsSync(capturedWorktreeRoot)).toBe(false);

    // Verify user's dirty working tree and checked-out branch are untouched
    expect(await git(["rev-parse", "--abbrev-ref", "HEAD"], repoDir)).toBe("main");
    expect(await readFile(path.join(repoDir, "src", "api", "handler.ts"), "utf8")).toBe(
      "// DIRTY LOCAL EDIT THAT MUST STAY UNTOUCHED\n",
    );

    // Verify cleanup also happens when callback throws
    let errorWorktreeRoot = "";
    await expect(
      withReadOnlyWorktree(repoDir, headSha, async (wt) => {
        errorWorktreeRoot = wt.rootDir;
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(existsSync(errorWorktreeRoot)).toBe(false);
    const worktreesList = await git(["worktree", "list", "--porcelain"], repoDir);
    expect(worktreesList).not.toContain("behavvy-wt-");
  });

  it("rejects invalid git SHAs and path traversal attempts", () => {
    expect(() => validateGitSha("--orphan")).toThrow(RangeError);
    expect(() => validateGitSha("abc")).toThrow(RangeError);
    expect(() => validateGitSha("1234567; rm -rf /")).toThrow(RangeError);
    expect(validateGitSha("a1b2c3d")).toBe("a1b2c3d");

    expect(() => assertSafeRelativePath("../secret.txt")).toThrow(RangeError);
    expect(() => assertSafeRelativePath("/etc/passwd")).toThrow(RangeError);
    expect(() => assertSafeRelativePath("C:/Windows/win.ini")).toThrow(RangeError);
    expect(() => assertSafeRelativePath("src/a/../../secret.ts")).toThrow(RangeError);
    expect(assertSafeRelativePath("./src\\api\\handler.ts")).toBe("src/api/handler.ts");
  });

  it("returns undefined gracefully when headSha is not present in the local git repository", async () => {
    const { repoDir, baseSha } = await createSampleRepo();
    const snapshot = await tryLoadRepoAnalysisSnapshotFromGit(
      repoDir,
      {
        schemaVersion: 3,
        repo: "example/app",
        pullRequest: {
          number: 1,
          title: "Missing commit",
          body: "",
        },
        baseSha,
        headSha: "deadbeef1234567",
        commits: [],
        files: [],
      },
      new Set(["src/api/handler.ts"]),
      nothingIgnored,
    );
    expect(snapshot).toBeUndefined();
  });

  it("keeps where a renamed file lived at base, with its base content", async () => {
    const repoDir = await mkdtemp(path.join(os.tmpdir(), "pr-storyboard-rename-repo-"));
    tempDirs.push(repoDir);
    await git(["init", "-b", "main"], repoDir);
    await git(["config", "user.email", "test@example.com"], repoDir);
    await git(["config", "user.name", "Test User"], repoDir);
    await mkdir(path.join(repoDir, "src", "old"), { recursive: true });
    await writeFile(path.join(repoDir, "src", "old", "mod.ts"), "export const a = 1;\n", "utf8");
    await git(["add", "."], repoDir);
    await git(["commit", "-m", "base commit"], repoDir);
    const baseSha = await git(["rev-parse", "HEAD"], repoDir);
    await mkdir(path.join(repoDir, "src", "new"), { recursive: true });
    await git(["mv", "src/old/mod.ts", "src/new/mod.ts"], repoDir);
    await git(["commit", "-m", "move"], repoDir);
    const headSha = await git(["rev-parse", "HEAD"], repoDir);

    const snapshot = await tryLoadRepoAnalysisSnapshotFromGit(
      repoDir,
      {
        schemaVersion: 3,
        repo: "example/app",
        pullRequest: {
          number: 2,
          title: "Move a module",
          body: "",
        },
        baseSha,
        headSha,
        commits: [],
        files: [
          {
            path: "src/new/mod.ts",
            previousPath: "src/old/mod.ts",
            status: "renamed",
            additions: 0,
            deletions: 0,
          },
        ],
      },
      new Set(["src/new/mod.ts"]),
      nothingIgnored,
    );

    expect(snapshot?.changedFilePairs).toEqual([
      {
        path: "src/new/mod.ts",
        status: "renamed",
        previousPath: "src/old/mod.ts",
        baseContent: "export const a = 1;\n",
        headContent: "export const a = 1;\n",
      },
    ]);
    expect(snapshot?.baseFiles).toEqual([
      { path: "src/old/mod.ts", content: "export const a = 1;\n" },
    ]);
    expect(snapshot?.trackedFiles).toEqual(["src/new/mod.ts"]);
  });

  it("neither lists nor reads an ignored file", async () => {
    const { repoDir, baseSha, headSha } = await createSampleRepo();
    const snapshot = await tryLoadRepoAnalysisSnapshotFromGit(
      repoDir,
      {
        schemaVersion: 3,
        repo: "example/app",
        pullRequest: { number: 3, title: "Ignore a directory", body: "" },
        baseSha,
        headSha,
        commits: [],
        files: [{ path: "src/api/handler.ts", status: "modified", additions: 1, deletions: 1 }],
      },
      new Set(["src/api/handler.ts"]),
      (filePath) => filePath.startsWith("src/auth/"),
    );
    expect(snapshot?.trackedFiles).toEqual(["src/api/handler.ts"]);
    expect(snapshot?.repoFiles.map((file) => file.path)).toEqual(["src/api/handler.ts"]);
  });

  it("skips oversized and binary base blobs in readFileAtRef and skips escaping symlinks in readFile", async () => {
    const repoDir = await mkdtemp(path.join(os.tmpdir(), "pr-storyboard-guards-repo-"));
    const outsideDir = await mkdtemp(path.join(os.tmpdir(), "pr-storyboard-outside-"));
    tempDirs.push(repoDir, outsideDir);

    await git(["init", "-b", "main"], repoDir);
    await git(["config", "user.email", "test@example.com"], repoDir);
    await git(["config", "user.name", "Test User"], repoDir);

    await mkdir(path.join(repoDir, "src"), { recursive: true });
    await writeFile(path.join(repoDir, "src", "normal.ts"), "export const ok = 1;\n", "utf8");
    await writeFile(path.join(repoDir, "src", "huge.ts"), "x".repeat(600 * 1024), "utf8");
    await writeFile(path.join(repoDir, "src", "binary.ts"), Buffer.from([0x61, 0x00, 0x62]));
    const outsideSecret = path.join(outsideDir, "secret.txt");
    await writeFile(outsideSecret, "TOP_SECRET", "utf8");

    await git(["add", "."], repoDir);
    await git(["commit", "-m", "base with huge and binary"], repoDir);
    const sha = await git(["rev-parse", "HEAD"], repoDir);

    await withReadOnlyWorktree(repoDir, sha, async (wt) => {
      expect(await wt.readFileAtRef(sha, "src/normal.ts")).toBe("export const ok = 1;\n");
      expect(await wt.readFileAtRef(sha, "src/huge.ts")).toBeUndefined();
      expect(await wt.readFileAtRef(sha, "src/binary.ts")).toBeUndefined();

      // Verify escaping symlink returns undefined rather than throwing or leaking outside content
      let symlinkCreated = false;
      try {
        await symlink(outsideSecret, path.join(wt.rootDir, "src", "escape.ts"));
        symlinkCreated = true;
      } catch {
        // Windows without Developer Mode may disallow creating file symlinks; directory junction fallback:
        try {
          await symlink(outsideDir, path.join(wt.rootDir, "src", "escape-dir"), "junction");
          symlinkCreated = true;
          expect(await wt.readFile("src/escape-dir/secret.txt")).toBeUndefined();
        } catch {
          symlinkCreated = false;
        }
      }
      if (symlinkCreated && existsSync(path.join(wt.rootDir, "src", "escape.ts"))) {
        expect(await wt.readFile("src/escape.ts")).toBeUndefined();
      }
    });
  });

  it("does not prune unrelated user worktrees on normal cleanup (R7)", async () => {
    const { repoDir, baseSha, headSha } = await createSampleRepo();
    const userWorktreeDir = await mkdtemp(path.join(os.tmpdir(), "pr-storyboard-user-wt-"));
    const detachedPath = path.join(userWorktreeDir, "unmounted");
    tempDirs.push(userWorktreeDir);

    await git(["worktree", "add", "--detach", detachedPath, baseSha], repoDir);
    // Simulate a user worktree on a temporarily unmounted volume (directory missing, admin entry present)
    await rm(detachedPath, { recursive: true, force: true });

    await withReadOnlyWorktree(repoDir, headSha, async (wt) => {
      expect(await wt.readFile("src/api/handler.ts")).toContain("strict: boolean");
    });

    const worktreeList = await git(["worktree", "list", "--porcelain"], repoDir);
    expect(worktreeList).toContain("prunable");
    expect(worktreeList).not.toContain("behavvy-wt-");
  });

  it("returns undefined gracefully when worktree materialization fails despite headSha existing (R6)", async () => {
    const { repoDir, baseSha, headSha } = await createSampleRepo();
    // Block git worktree creation by placing a regular file where .git/worktrees must live
    await writeFile(path.join(repoDir, ".git", "worktrees"), "blocked", "utf8");

    const snapshot = await tryLoadRepoAnalysisSnapshotFromGit(
      repoDir,
      {
        schemaVersion: 3,
        repo: "example/app",
        pullRequest: {
          number: 2,
          title: "Worktree add fails",
          body: "",
        },
        baseSha,
        headSha,
        commits: [],
        files: [{ path: "src/api/handler.ts", status: "modified", additions: 1, deletions: 1 }],
      },
      new Set(["src/api/handler.ts"]),
      nothingIgnored,
    );
    expect(snapshot).toBeUndefined();
  });

  it("retains all included changed files even when tracked source files exceed the cap (R8)", () => {
    const selected = selectCandidateRepoFiles(
      ["a.ts", "b.ts", "c.ts", "d.ts", "docs/guide.md", "z/changed-1.ts", "z/changed-2.custom"],
      new Set(["z/changed-1.ts", "z/changed-2.custom"]),
      3,
    );
    expect(selected).toEqual(["z/changed-1.ts", "z/changed-2.custom", "a.ts"]);

    // When changed files alone exceed maxRepoFiles, all changed files are still retained
    const allChangedKept = selectCandidateRepoFiles(
      ["a.ts", "z/c1.ts", "z/c2.ts", "z/c3.ts"],
      new Set(["z/c1.ts", "z/c2.ts", "z/c3.ts"]),
      2,
    );
    expect(allChangedKept).toEqual(["z/c1.ts", "z/c2.ts", "z/c3.ts"]);
  });

  it("removes only the targeted worktree admin entry on fallback cleanup without pruning unrelated user worktrees (R13)", async () => {
    const { repoDir, baseSha, headSha } = await createSampleRepo();
    const userWorktreeRoot = await mkdtemp(path.join(os.tmpdir(), "pr-storyboard-user-wt2-"));
    const disposableRoot = await mkdtemp(path.join(os.tmpdir(), "pr-storyboard-disp-wt2-"));
    tempDirs.push(userWorktreeRoot, disposableRoot);

    const userWtPath = path.join(userWorktreeRoot, "unmounted");
    const dispWtPath = path.join(disposableRoot, "head");
    await git(["worktree", "add", "--detach", userWtPath, baseSha], repoDir);
    await git(["worktree", "add", "--detach", dispWtPath, headSha], repoDir);
    // Simulate user worktree on unmounted volume
    await rm(userWtPath, { recursive: true, force: true });

    await removeWorktreeAdminDir(dispWtPath, repoDir);
    await rm(dispWtPath, { recursive: true, force: true });

    const worktreeList = await git(["worktree", "list", "--porcelain"], repoDir);
    expect(worktreeList).toContain("prunable");
    expect(worktreeList).not.toContain("pr-storyboard-disp-wt2-");
  });
});
