import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const REPO_ROOT = process.cwd();
const GATE = path.join(REPO_ROOT, ".claude", "hooks", "safety-gate.mjs");

type Finding = { id: number; severity: string };

let repo: string;

function git(...args: string[]): string {
  return execFileSync(
    "git",
    ["-c", "user.name=gate", "-c", "user.email=gate@example.com", ...args],
    { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
  ).trim();
}

function commit(file: string, message = `change ${file}`): string {
  const full = path.join(repo, file);
  mkdirSync(path.dirname(full), { recursive: true });
  writeFileSync(full, `${Math.random()}\n`);
  git("add", file);
  git("commit", "-q", "-m", message);
  return git("rev-parse", "HEAD");
}

function stateDir(): string {
  return path.resolve(repo, git("rev-parse", "--git-path", "agy-review"), "feat_x");
}

function recordRound(round: number, findings: Finding[]): void {
  mkdirSync(stateDir(), { recursive: true });
  const head = git("rev-parse", "HEAD");
  writeFileSync(
    path.join(stateDir(), `round-${round}.json`),
    JSON.stringify({ round, head, findings }),
  );
}

function recordDispositions(entries: Record<string, unknown>[]): void {
  writeFileSync(
    path.join(stateDir(), "dispositions.json"),
    JSON.stringify(entries.map((e) => ({ reason: "decided", ...e }))),
  );
}

function verdict(command: string, cwd = repo): { decision?: string; reason?: string } {
  const home = path.dirname(repo);
  const result = spawnSync(process.execPath, [GATE], {
    input: JSON.stringify({ tool_name: "Bash", tool_input: { command }, cwd }),
    encoding: "utf8",
    env: { ...process.env, CLAUDE_PROJECT_DIR: REPO_ROOT, HOME: home, USERPROFILE: home },
  });
  expect(result.status).toBe(0);
  const out = result.stdout.trim() === "" ? {} : JSON.parse(result.stdout);
  return {
    decision: out.hookSpecificOutput?.permissionDecision,
    reason: out.hookSpecificOutput?.permissionDecisionReason,
  };
}

beforeEach(() => {
  repo = mkdtempSync(path.join(os.tmpdir(), "pr-storyboard-review-gate-"));
  git("init", "-q", "-b", "main");
  commit("src/a.ts", "init");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  git("switch", "-q", "-c", "feat/x");
});

afterEach(() => {
  rmSync(repo, { recursive: true, force: true });
});

describe("pre-PR review gate (safety-gate, ADR-0014)", () => {
  it("blocks pushing or opening a PR for code changes agy has not reviewed", () => {
    commit("src/b.ts");
    for (const command of ["git push", "git push -u origin feat/x", "gh pr create --fill"]) {
      const { decision, reason } = verdict(command);
      expect(decision, command).toBe("deny");
      expect(reason).toContain("npm run review:agy");
      expect(reason).toContain("docs/adr/0014-pre-pr-cross-model-review.md");
    }
    expect(verdict("git status").decision).toBeUndefined();
    expect(verdict("gh pr view").decision).toBeUndefined();
  });

  it("lets a branch with only documentation changes through unreviewed", () => {
    commit("docs/note.md");
    commit("README.md");
    expect(verdict("git push").decision).toBeUndefined();
  });

  it("lets the main branch through", () => {
    git("switch", "-q", "main");
    commit("src/b.ts");
    expect(verdict("git push").decision).toBeUndefined();
  });

  it("lets the branch through once the last round saw HEAD and every finding is decided", () => {
    commit("src/b.ts");
    recordRound(1, [{ id: 1, severity: "low" }]);
    expect(verdict("git push").reason).toContain("round:id 1:1");
    recordDispositions([{ round: 1, id: 1, disposition: "dismissed" }]);
    expect(verdict("git push").decision).toBeUndefined();
  });

  it("names the code commits made after the last round, unless they carry the skip trailer", () => {
    commit("src/b.ts");
    recordRound(1, []);
    const late = commit("src/c.ts");
    expect(verdict("git push").reason).toContain(late.slice(0, 7));
    commit("docs/after.md");
    expect(verdict("git push").reason).toContain(late.slice(0, 7));
    git("reset", "-q", "--hard", "HEAD~2");
    commit("src/c.ts", "change c\n\nAgy-Review-Skip: applies a typo fix");
    commit("docs/after.md");
    expect(verdict("git push").decision).toBeUndefined();
  });

  it("requires another round after fixing a medium or worse finding, trailer or not", () => {
    commit("src/b.ts");
    recordRound(1, [{ id: 1, severity: "medium" }]);
    recordDispositions([{ round: 1, id: 1, disposition: "fixed" }]);
    git("commit", "-q", "--allow-empty", "-m", "fix\n\nAgy-Review-Skip: small");
    expect(verdict("git push").reason).toContain("Run round 2");
  });

  it("at the round cap, sends the decision to the user instead of another round", () => {
    commit("src/b.ts");
    for (const round of [1, 2, 3]) recordRound(round, []);
    commit("src/c.ts");
    const { decision, reason } = verdict("git push");
    expect(decision).toBe("deny");
    expect(reason).toContain("ask the user");
    expect(reason).not.toContain("Run round 4");
  });

  it("blocks when HEAD no longer contains the reviewed commit", () => {
    commit("src/b.ts");
    recordRound(1, []);
    git("reset", "-q", "--hard", "HEAD~1");
    commit("src/c.ts");
    expect(verdict("git push").reason).toContain("no longer contains");
    expect(verdict("git push").reason).toContain("Run round 2");
  });

  it("after a rebase at the round cap, points to starting a new cycle", () => {
    commit("src/b.ts");
    for (const round of [1, 2, 3]) recordRound(round, []);
    git("commit", "-q", "--amend", "-m", "reworded");
    const { reason } = verdict("git push");
    expect(reason).toContain("no longer contains");
    expect(reason).toContain("--reset");
  });

  it.each([
    [{ disposition: "fix" }, "disposition must be"],
    [{ disposition: "dismissed", reason: " " }, "reason is required"],
    [{ disposition: "fixed", round: "1", id: "1" }, "must be integers"],
    [{ disposition: "fixed", id: 9 }, "no finding with round 1 and id 9"],
  ])("blocks, naming dispositions.json, on a malformed disposition %j", (entry, why) => {
    commit("src/b.ts");
    recordRound(1, [{ id: 1, severity: "medium" }]);
    recordDispositions([{ round: 1, id: 1, ...entry }]);
    const { decision, reason } = verdict("git push");
    expect(decision).toBe("deny");
    expect(reason).toContain("dispositions.json");
    expect(reason).toContain(why);
  });

  it("counts code merged in from another branch, and edits made in a merge commit", () => {
    commit("src/b.ts");
    recordRound(1, []);
    git("switch", "-q", "-c", "side", "main");
    const side = commit("src/side.ts");
    git("switch", "-q", "feat/x");
    git("merge", "-q", "--no-edit", "side");
    expect(verdict("git push").reason).toContain(side.slice(0, 7));

    git("reset", "-q", "--hard", "HEAD~1");
    git("merge", "-q", "--no-commit", "side");
    git("reset", "-q", "HEAD", "--", "src/side.ts");
    rmSync(path.join(repo, "src/side.ts"));
    writeFileSync(path.join(repo, "src/evil.ts"), "edit made while merging\n");
    git("add", "src/evil.ts");
    git("commit", "-q", "--no-edit", "-m", "merge side");
    git("update-ref", "refs/remotes/origin/main", "side");
    // side is now on the base, so its own commit no longer counts; the merge's edit still does.
    expect(verdict("git push").reason).toContain(git("rev-parse", "--short=7", "HEAD").slice(0, 7));
  });

  it("lets a clean merge of the base through", () => {
    commit("src/b.ts");
    recordRound(1, []);
    git("switch", "-q", "main");
    commit("src/upstream.ts");
    git("update-ref", "refs/remotes/origin/main", "HEAD");
    git("switch", "-q", "feat/x");
    git("merge", "-q", "--no-edit", "origin/main");
    expect(verdict("git push").decision).toBeUndefined();
  });

  it("resolves ~ in git -C before checking the review", () => {
    commit("src/b.ts");
    const { decision } = verdict(`git -C ~/${path.basename(repo)} push`, REPO_ROOT);
    expect(decision).toBe("deny");
  });

  it("blocks with the file name when the record is unreadable", () => {
    commit("src/b.ts");
    mkdirSync(stateDir(), { recursive: true });
    writeFileSync(path.join(stateDir(), "round-1.json"), "{");
    const { decision, reason } = verdict("git push");
    expect(decision).toBe("deny");
    expect(reason).toContain("round-1.json");
  });
});
