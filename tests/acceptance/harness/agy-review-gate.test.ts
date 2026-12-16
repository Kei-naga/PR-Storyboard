import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const REPO_ROOT = process.cwd();
const GATE = path.join(REPO_ROOT, ".claude", "hooks", "safety-gate.mjs");
const STATE = path.join(REPO_ROOT, "scripts", "agy-review-state.mjs");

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

function gitPath(): string {
  const which = spawnSync(process.platform === "win32" ? "where" : "which", ["git"], {
    encoding: "utf8",
  });
  return which.stdout.split(/\r?\n/)[0] ?? "git";
}

function stateDir(): string {
  return path.resolve(repo, git("rev-parse", "--git-path", "agy-review"), "feat_x");
}

function recordRound(
  round: number,
  findings: Finding[],
  cycle?: { cycle: number; since: string },
): void {
  mkdirSync(stateDir(), { recursive: true });
  const head = git("rev-parse", "HEAD");
  const merge_base = git("merge-base", "origin/main", "HEAD");
  writeFileSync(
    path.join(stateDir(), `round-${round}.json`),
    JSON.stringify({ round, ...cycle, head, merge_base, findings }),
  );
}

type Next = { round: number; cycle: number; roundInCycle: number; since: string };

// What the next `npm run review:agy` would review, without running agy.
function nextRound(nextCycle = false): Next {
  const code = `import(${JSON.stringify(pathToFileURL(STATE).href)}).then((m) => console.log(JSON.stringify(m.nextRound(process.cwd(), m.stateDir(process.cwd(), "feat/x"), process.argv[1], { nextCycle: process.argv[2] === "1" }))))`;
  const out = execFileSync(
    process.execPath,
    ["-e", code, git("merge-base", "origin/main", "HEAD"), nextCycle ? "1" : "0"],
    {
      cwd: repo,
      encoding: "utf8",
    },
  );
  return JSON.parse(out) as Next;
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
    expect(verdict("git push").reason).toContain("Run the next round");
  });

  it("after a cycle that ended, asks for the next round, not for the user", () => {
    commit("src/b.ts");
    for (const round of [1, 2, 3]) recordRound(round, []);
    commit("src/c.ts");
    const { decision, reason } = verdict("git push");
    expect(decision).toBe("deny");
    expect(reason).toContain("Run the next round");
  });

  it("asks for another round after a high fix in a light round", () => {
    commit("src/b.ts");
    for (const round of [1, 2]) recordRound(round, []);
    recordRound(3, [{ id: 1, severity: "high" }]);
    recordDispositions([{ round: 3, id: 1, disposition: "fixed" }]);
    commit("src/fix.ts", "fix\n\nAgy-Review-Skip: small");
    expect(verdict("git push").reason).toContain("Run the next round");
  });

  it("from round 3 on, lets a medium fix go with the skip trailer; before, does not", () => {
    commit("src/b.ts");
    recordRound(1, []);
    recordRound(2, [{ id: 1, severity: "medium" }]);
    recordDispositions([{ round: 2, id: 1, disposition: "fixed" }]);
    commit("src/fix.ts", "fix\n\nAgy-Review-Skip: medium fix");
    expect(verdict("git push").reason).toContain("Run the next round");

    git("reset", "-q", "--hard", "HEAD~1");
    recordRound(3, [{ id: 1, severity: "medium" }]);
    recordDispositions([
      { round: 2, id: 1, disposition: "fixed" },
      { round: 3, id: 1, disposition: "fixed" },
    ]);
    commit("src/fix.ts", "fix\n\nAgy-Review-Skip: medium fix in a light round");
    expect(verdict("git push").decision).toBeUndefined();
  });

  describe("at most five rounds per cycle, then the user decides", () => {
    // Five rounds of one cycle; the last one still has a high finding.
    function exhaustCycle(): void {
      commit("src/b.ts");
      for (const round of [1, 2, 3, 4, 5]) recordRound(round, [{ id: 1, severity: "high" }]);
      recordDispositions([1, 2, 3, 4, 5].map((round) => ({ round, id: 1, disposition: "fixed" })));
    }

    it("hands the decision to the user, and then accepts their trailer", () => {
      exhaustCycle();
      commit("src/c.ts");
      const { reason } = verdict("git push");
      expect(reason).toContain("ask the user");
      expect(reason).toContain("--next-cycle");
      expect(reason).not.toContain("Run the next round");
      git("commit", "-q", "--amend", "-m", "c\n\nAgy-Review-Skip: the user accepted it");
      expect(verdict("git push").decision).toBeUndefined();
    });

    it("does not stop a cycle that ended clean on its fifth round", () => {
      commit("src/b.ts");
      for (const round of [1, 2, 3, 4]) recordRound(round, [{ id: 1, severity: "high" }]);
      recordRound(5, []);
      recordDispositions([1, 2, 3, 4].map((round) => ({ round, id: 1, disposition: "fixed" })));
      commit("src/c.ts");
      expect(verdict("git push").reason).toContain("Run the next round");
      expect(nextRound()).toMatchObject({ round: 6, cycle: 2, roundInCycle: 1 });
    });

    it("starts no new cycle on its own after an exhausted one", () => {
      exhaustCycle();
      commit("src/c.ts");
      expect(nextRound()).toMatchObject({ exhausted: true });
      const reviewed = git("rev-parse", "HEAD~1");
      expect(nextRound(true)).toEqual({ round: 6, cycle: 2, roundInCycle: 1, since: reviewed });
    });

    it("holds after a rebase too", () => {
      exhaustCycle();
      git("commit", "-q", "--amend", "-m", "reworded");
      expect(nextRound()).toMatchObject({ exhausted: true });
      const { reason } = verdict("git push");
      expect(reason).toContain("ask the user");
      expect(reason).toContain("--next-cycle");
      expect(reason).not.toContain("Agy-Review-Skip");
    });

    it.each([
      ["no commit yet", () => {}],
      ["a docs-only fix", () => commit("docs/fix.md")],
    ])("does not pass a fixed high finding with %s and no user trailer", (_, act) => {
      exhaustCycle();
      act();
      expect(verdict("git push").reason).toContain("ask the user");
    });

    it("keeps the script from running a sixth round in the cycle", () => {
      exhaustCycle();
      commit("src/c.ts");
      // No agy on PATH: if the valve failed, the run would end in ENOENT, not exit 3.
      const result = spawnSync(
        process.execPath,
        [path.join(REPO_ROOT, "scripts", "agy-review.mjs")],
        {
          cwd: repo,
          encoding: "utf8",
          env: {
            ...process.env,
            PATH: path.dirname(process.execPath) + path.delimiter + path.dirname(gitPath()),
          },
        },
      );
      expect(result.status).toBe(3);
      expect(result.stderr).toContain("ran 5 rounds");
    });
  });

  it("blocks when HEAD no longer contains the reviewed commit", () => {
    commit("src/b.ts");
    recordRound(1, []);
    git("reset", "-q", "--hard", "HEAD~1");
    commit("src/c.ts");
    expect(verdict("git push").reason).toContain("no longer contains");
    expect(verdict("git push").reason).toContain("new cycle over the whole branch");
  });

  it("after a rebase, points to a new cycle over the whole branch", () => {
    commit("src/b.ts");
    recordRound(1, []);
    git("commit", "-q", "--amend", "-m", "reworded");
    const { reason } = verdict("git push");
    expect(reason).toContain("no longer contains");
    expect(reason).toContain("new cycle over the whole branch");
  });

  describe("cycles: one for each change since the last reviewed commit", () => {
    it("starts with the whole branch", () => {
      commit("src/b.ts");
      expect(nextRound()).toEqual({
        round: 1,
        cycle: 1,
        roundInCycle: 1,
        since: git("merge-base", "origin/main", "HEAD"),
      });
    });

    it("stays in the cycle while the last round had a medium or worse finding", () => {
      const base = git("merge-base", "origin/main", "HEAD");
      commit("src/b.ts");
      recordRound(1, [{ id: 1, severity: "high" }]);
      commit("src/fix.ts");
      expect(nextRound()).toEqual({ round: 2, cycle: 1, roundInCycle: 2, since: base });
      recordRound(2, [{ id: 1, severity: "low" }]);
      expect(nextRound()).toMatchObject({ round: 3, cycle: 2, roundInCycle: 1 });
    });

    it("after a cycle, reviews only what came after its last round", () => {
      commit("src/b.ts");
      recordRound(1, [{ id: 1, severity: "medium" }]);
      recordRound(2, []);
      const reviewed = git("rev-parse", "HEAD");
      commit("src/c.ts");
      expect(nextRound()).toEqual({ round: 3, cycle: 2, roundInCycle: 1, since: reviewed });
      recordRound(3, [{ id: 1, severity: "medium" }], { cycle: 2, since: reviewed });
      expect(nextRound()).toEqual({ round: 4, cycle: 2, roundInCycle: 2, since: reviewed });
    });

    it("from round 3 of a cycle on, only a critical or high finding continues it", () => {
      commit("src/b.ts");
      recordRound(1, []);
      const reviewed = git("rev-parse", "HEAD");
      commit("src/c.ts");
      const cycle2 = { cycle: 2, since: reviewed };
      // Rounds 2 and 3 of the branch are rounds 1 and 2 of cycle 2: medium still continues.
      recordRound(2, [{ id: 1, severity: "medium" }], cycle2);
      recordRound(3, [{ id: 1, severity: "medium" }], cycle2);
      expect(nextRound()).toMatchObject({ round: 4, cycle: 2, roundInCycle: 3 });
      recordRound(4, [{ id: 1, severity: "medium" }], cycle2);
      commit("src/d.ts");
      expect(nextRound()).toMatchObject({ round: 5, cycle: 3, roundInCycle: 1 });
    });

    function mergeNewBase(): string {
      git("switch", "-q", "main");
      commit("src/upstream.ts");
      git("update-ref", "refs/remotes/origin/main", "HEAD");
      git("switch", "-q", "feat/x");
      git("merge", "-q", "--no-edit", "origin/main");
      return git("merge-base", "origin/main", "HEAD");
    }

    it("follows the merge base when the base is merged in during a whole-branch cycle", () => {
      commit("src/b.ts");
      recordRound(1, [{ id: 1, severity: "high" }]);
      const base = mergeNewBase();
      expect(nextRound()).toMatchObject({ cycle: 1, roundInCycle: 2, since: base });
    });

    it("falls back to the whole branch when the base is merged in after the cycle's start", () => {
      commit("src/b.ts");
      recordRound(1, []);
      commit("src/c.ts");
      const base = mergeNewBase();
      commit("src/d.ts");
      expect(nextRound()).toMatchObject({ cycle: 2, since: base });
    });

    it("after a rebase, reviews the whole branch again", () => {
      commit("src/b.ts");
      recordRound(1, []);
      git("commit", "-q", "--amend", "-m", "reworded");
      expect(nextRound()).toMatchObject({
        cycle: 2,
        since: git("merge-base", "origin/main", "HEAD"),
      });
    });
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

  it.each([
    ["-s ours, dropping the base's change", ["-s", "ours"]],
    ["a conflict resolved by keeping one side", ["-X", "ours"]],
  ])("counts a merge of the base made with %s", (_, strategy) => {
    writeFileSync(path.join(repo, "src/a.ts"), "branch side\n");
    git("commit", "-q", "-am", "branch edit");
    recordRound(1, []);
    git("switch", "-q", "main");
    writeFileSync(path.join(repo, "src/a.ts"), "base side\n");
    git("commit", "-q", "-am", "base edit");
    git("update-ref", "refs/remotes/origin/main", "HEAD");
    git("switch", "-q", "feat/x");
    git("merge", "-q", "--no-edit", ...strategy, "origin/main");
    const merge = git("rev-parse", "HEAD");
    expect(verdict("git push").reason).toContain(merge.slice(0, 7));
  });

  it("counts a modify/delete conflict resolved by keeping the modified file", () => {
    writeFileSync(path.join(repo, "src/a.ts"), "branch side\n");
    git("commit", "-q", "-am", "branch edit");
    recordRound(1, []);
    git("switch", "-q", "main");
    git("rm", "-q", "src/a.ts");
    git("commit", "-q", "-m", "base deletes a");
    git("update-ref", "refs/remotes/origin/main", "HEAD");
    git("switch", "-q", "feat/x");
    expect(() => git("merge", "-q", "--no-edit", "origin/main")).toThrow();
    git("add", "src/a.ts");
    git("commit", "-q", "--no-edit");
    const merge = git("rev-parse", "HEAD");
    expect(verdict("git push").reason).toContain(merge.slice(0, 7));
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
