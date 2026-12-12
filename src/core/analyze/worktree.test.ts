import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import {
  assertSafeRelativePath,
  tryLoadRepoAnalysisSnapshotFromGit,
  validateGitSha,
  withReadOnlyWorktree,
} from "./worktree.js";

const execFileAsync = promisify(execFile);

async function git(args: ReadonlyArray<string>, cwd: string): Promise<string> {
  const { stdout } = await execFileAsync("git", [...args], { cwd, encoding: "utf8" });
  return stdout.trim();
}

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
    expect(worktreesList).not.toContain("pr-storyboard-wt-");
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
        schemaVersion: 1,
        repo: "example/app",
        number: 1,
        title: "Missing commit",
        body: "",
        baseSha,
        headSha: "deadbeef1234567",
        commits: [],
        files: [],
      },
      new Set(["src/api/handler.ts"]),
    );
    expect(snapshot).toBeUndefined();
  });
});
