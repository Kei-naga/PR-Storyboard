// The agy-review record of a branch, shared by scripts/agy-review.mjs (which writes it) and the
// push gate in .claude/hooks/agy-review-gate.mjs (which reads it). See docs/adr/0014.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

export const MAX_ROUNDS = 3;
export const SEVERITIES = ["critical", "high", "medium", "low"];
export const BLOCKING = new Set(["critical", "high", "medium"]);
// A commit after the last round that carries this trailer is accepted without another round.
export const SKIP_TRAILER = "Agy-Review-Skip";

export function git(cwd, ...args) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    maxBuffer: 1 << 28,
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

export function branchSlug(branch) {
  return branch.replace(/[^\w.-]+/g, "_");
}

export function stateDir(cwd, branch) {
  return path.resolve(cwd, git(cwd, "rev-parse", "--git-path", "agy-review"), branchSlug(branch));
}

export function readJson(file, fallback) {
  if (!existsSync(file)) return fallback;
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch (e) {
    throw new Error(`${file} is not valid JSON: ${e.message}`);
  }
}

export function previousRounds(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .map((f) => /^round-(\d+)\.json$/.exec(f))
    .filter(Boolean)
    .map((m) => Number(m[1]))
    .sort((a, b) => a - b);
}

export function readRound(dir, n) {
  const file = path.join(dir, `round-${n}.json`);
  const round = readJson(file, undefined);
  if (!Array.isArray(round?.findings)) throw new Error(`${file}: findings must be a JSON array`);
  return round;
}

export function readDispositions(dir) {
  const file = path.join(dir, "dispositions.json");
  const list = readJson(file, []);
  if (!Array.isArray(list)) throw new Error(`${file}: must be a JSON array`);
  return list;
}

// "round:id" of every finding in the given rounds that has no disposition yet.
export function openFindings(dir, rounds, dispositions) {
  const answered = new Set(dispositions.map((d) => `${d?.round}:${d?.id}`));
  return rounds.flatMap((n) =>
    readRound(dir, n)
      .findings.filter((f) => !answered.has(`${n}:${f.id}`))
      .map((f) => `${n}:${f.id}`),
  );
}

const isCodePath = (p) => !p.startsWith("docs/") && !p.endsWith(".md");

function revOrNull(cwd, ...args) {
  try {
    return git(cwd, ...args);
  } catch {
    return null;
  }
}

// Whether the branch at cwd may be pushed or proposed as a pull request. Returns undefined when it
// may, or { problem, fix } when agy has not seen its code changes (docs/adr/0014).
export function pushReadiness(cwd) {
  const branch = revOrNull(cwd, "rev-parse", "--abbrev-ref", "HEAD");
  if (branch === null || branch === "HEAD" || branch === "main") return undefined;
  const base = revOrNull(cwd, "rev-parse", "--verify", "--quiet", "origin/main")
    ? "origin/main"
    : "main";
  const mergeBase = revOrNull(cwd, "merge-base", base, "HEAD");
  if (!mergeBase) return undefined;
  const changed = git(cwd, "diff", "--name-only", mergeBase, "HEAD").split("\n").filter(Boolean);
  if (!changed.some(isCodePath)) return undefined;

  const run = "run `npm run review:agy` and follow .agents/skills/agy-review/SKILL.md";
  const dir = stateDir(cwd, branch);
  const rounds = previousRounds(dir);
  if (rounds.length === 0) {
    return { problem: `agy has not reviewed ${branch} yet.`, fix: `${run}.` };
  }
  const dispositions = readDispositions(dir);
  const open = openFindings(dir, rounds, dispositions);
  if (open.length > 0) {
    return {
      problem: `findings without a disposition (round:id ${open.join(", ")}).`,
      fix: `Fix or dismiss each one and record it in ${path.join(dir, "dispositions.json")}.`,
    };
  }

  const last = readRound(dir, rounds.at(-1));
  const atCap = rounds.length >= MAX_ROUNDS;
  const more = atCap
    ? `All ${MAX_ROUNDS} rounds are used: ask the user whether this may go out unreviewed, and if so add a "${SKIP_TRAILER}: <their reason>" trailer to those commits.`
    : `Run round ${rounds.length + 1}: ${run}.`;
  if (revOrNull(cwd, "merge-base", "--is-ancestor", String(last.head), "HEAD") === null) {
    return {
      problem: `HEAD no longer contains ${String(last.head).slice(0, 7)}, the commit round ${last.round} reviewed.`,
      fix: more,
    };
  }
  const fixedBlocking = dispositions.some(
    (d) =>
      d.round === last.round &&
      d.disposition === "fixed" &&
      BLOCKING.has(last.findings.find((f) => f.id === d.id)?.severity),
  );
  if (fixedBlocking && !atCap) {
    return {
      problem: `the fixes for round ${last.round}'s critical, high or medium findings have not been checked by agy.`,
      fix: more,
    };
  }
  const trailer = new RegExp(`^${SKIP_TRAILER}:[ \\t]*\\S`, "m");
  const unreviewed = git(cwd, "rev-list", "--first-parent", "--no-merges", `${last.head}..HEAD`)
    .split("\n")
    .filter(Boolean)
    .filter((c) =>
      git(cwd, "diff-tree", "--no-commit-id", "--name-only", "-r", c)
        .split("\n")
        .some((p) => p && isCodePath(p)),
    )
    .filter((c) => !trailer.test(git(cwd, "log", "-1", "--format=%B", c)));
  if (unreviewed.length === 0) return undefined;
  return {
    problem: `code commits after round ${last.round} that agy has not seen: ${unreviewed.map((c) => c.slice(0, 7)).join(", ")}.`,
    fix: atCap
      ? more
      : `${more} A commit that only fixes a low finding of round ${last.round}, or only applies a reviewer's small fix, may instead carry a "${SKIP_TRAILER}: <reason>" trailer.`,
  };
}
