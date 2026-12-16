// The agy-review record of a branch, shared by scripts/agy-review.mjs (which writes it) and the
// push gate in .claude/hooks/agy-review-gate.mjs (which reads it). See docs/adr/0014.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

// A cycle reviews one change: the whole branch first, then the commits since the last reviewed one.
// It ends with a round that has no finding calling for another round. It may run at most this many
// rounds; a cycle that reaches it with such a finding still open is exhausted, a safety valve against
// a review that never settles, and the user decides what happens next.
export const MAX_ROUNDS = 5;
export const SEVERITIES = ["critical", "high", "medium", "low"];
export const BLOCKING = new Set(["critical", "high", "medium"]);
// From this round of a cycle on, a round is light: agy thinks with less effort, and only a critical
// or high finding calls for another round.
export const LIGHT_FROM_ROUND = 3;
export const FULL_EFFORT = "high";
export const LIGHT_EFFORT = "medium";
const LIGHT_BLOCKING = new Set(["critical", "high"]);
export const isLight = (roundInCycle) => roundInCycle >= LIGHT_FROM_ROUND;
// The severities that, found in the given round of a cycle, call for another round.
export const blockingIn = (roundInCycle) => (isLight(roundInCycle) ? LIGHT_BLOCKING : BLOCKING);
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

// Each disposition joined with the finding it answers. Throws, naming the file, on any entry that
// is malformed or answers no finding of the given rounds.
export function readDispositions(dir, rounds) {
  const file = path.join(dir, "dispositions.json");
  const fail = (why) => {
    throw new Error(`${file}: ${why}`);
  };
  const list = readJson(file, []);
  if (!Array.isArray(list)) fail("must be a JSON array");
  const findings = new Map();
  for (const n of rounds) {
    for (const f of readRound(dir, n).findings) findings.set(`${n}:${f.id}`, f);
  }
  return list.map((d, i) => {
    const at = `entry ${i}`;
    if (!d || typeof d !== "object" || Array.isArray(d)) fail(`${at} is not an object`);
    if (!Number.isInteger(d.round) || !Number.isInteger(d.id)) {
      fail(`${at}: round and id must be integers`);
    }
    if (!["fixed", "dismissed"].includes(d.disposition)) {
      fail(
        `${at}: disposition must be "fixed" or "dismissed", got ${JSON.stringify(d.disposition)}`,
      );
    }
    if (typeof d.reason !== "string" || d.reason.trim() === "") fail(`${at}: reason is required`);
    const finding = findings.get(`${d.round}:${d.id}`);
    if (!finding) fail(`${at}: no finding with round ${d.round} and id ${d.id}`);
    return { ...finding, round: d.round, disposition: d.disposition, reason: d.reason };
  });
}

// "round:id" of every finding in the given rounds that has no disposition yet.
export function openFindings(dir, rounds, dispositions) {
  const answered = new Set(dispositions.map((d) => `${d.round}:${d.id}`));
  return rounds.flatMap((n) =>
    readRound(dir, n)
      .findings.filter((f) => !answered.has(`${n}:${f.id}`))
      .map((f) => `${n}:${f.id}`),
  );
}

const cycleOf = (round) => round.cycle ?? 1;
const sinceOf = (round) => round.since ?? round.merge_base;

// The last round and where its cycle stands.
function lastCycle(dir, rounds) {
  const last = readRound(dir, rounds.at(-1));
  const cycle = cycleOf(last);
  const inCycle = rounds.filter((n) => cycleOf(readRound(dir, n)) === cycle).length;
  const blocking = blockingIn(inCycle);
  const open = last.findings.some((x) => blocking.has(x.severity));
  return { last, cycle, inCycle, blocking, open, exhausted: open && inCycle >= MAX_ROUNDS };
}

// The round the next run makes: its number, its cycle, and the commit its diff starts from.
// exhausted: the cycle used all its rounds; only nextCycle (the user's call) starts another.
export function nextRound(cwd, dir, mergeBase, { nextCycle = false } = {}) {
  const rounds = previousRounds(dir);
  if (rounds.length === 0) return { round: 1, cycle: 1, roundInCycle: 1, since: mergeBase };
  const { last, cycle, inCycle, open, exhausted } = lastCycle(dir, rounds);
  const round = rounds.at(-1) + 1;
  if (revOrNull(cwd, "merge-base", "--is-ancestor", String(last.head), "HEAD") === null) {
    // Rebased or amended: the reviewed commits are gone, so the next cycle covers the whole branch.
    const whole = { round, cycle: cycle + 1, roundInCycle: 1, since: mergeBase };
    return exhausted && !nextCycle ? { ...whole, exhausted: true } : whole;
  }
  // A whole-branch cycle follows the current merge base. An incremental one falls back to the whole
  // branch once the base has been merged in after its start: a diff from that start would then
  // count the merged base commits as the branch's change.
  const scope = (start) =>
    start === last.merge_base ||
    revOrNull(cwd, "merge-base", "--is-ancestor", mergeBase, start) === null
      ? mergeBase
      : start;
  const newCycle = { round, cycle: cycle + 1, roundInCycle: 1, since: scope(String(last.head)) };
  if (exhausted) return nextCycle ? newCycle : { ...newCycle, exhausted: true };
  if (!open) return newCycle;
  return { round, cycle, roundInCycle: inCycle + 1, since: scope(sinceOf(last)) };
}

// The paths a commit changes. For a two-parent merge, the paths where it differs from what git's
// own merge of its parents gives: a conflict resolution, a side taken with -s ours or --theirs, or
// an edit made while merging, plus every path git could not merge. A clean merge changes none.
function changedBy(cwd, commit) {
  const [, ...parents] = git(cwd, "rev-list", "--parents", "-n", "1", commit).split(" ");
  const names = (...args) =>
    git(cwd, "diff", "--name-only", ...args)
      .split("\n")
      .filter(Boolean);
  if (parents.length < 2)
    return git(cwd, "diff-tree", "--no-commit-id", "--name-only", "-r", commit)
      .split("\n")
      .filter(Boolean);
  if (parents.length > 2) return names(parents[0], commit);
  let out;
  let conflicted = [];
  try {
    out = git(cwd, "merge-tree", "--write-tree", "--name-only", "--no-messages", ...parents);
  } catch (e) {
    // Exit 1 means conflicts. Some (modify/delete, binary, mode) leave one parent's entry in the
    // tree instead of markers, so a resolution can match the tree: count every conflicted path.
    if (e.status !== 1) return names(parents[0], commit);
    out = String(e.stdout ?? "").trim();
    conflicted = out.split("\n").slice(1).filter(Boolean);
    // A conflict can be reported with no path (git-merge-tree(1), "Mistakes to avoid").
    if (conflicted.length === 0) return names(parents[0], commit);
  }
  const tree = out.split("\n")[0]?.trim();
  if (!tree) return names(parents[0], commit);
  return [...new Set([...conflicted, ...names(tree, commit)])];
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
  const dispositions = readDispositions(dir, rounds);
  const open = openFindings(dir, rounds, dispositions);
  if (open.length > 0) {
    return {
      problem: `findings without a disposition (round:id ${open.join(", ")}).`,
      fix: `Fix or dismiss each one and record it in ${path.join(dir, "dispositions.json")}.`,
    };
  }

  const { last, blocking, exhausted } = lastCycle(dir, rounds);
  const askUser = `Round ${last.round} ended a cycle of ${MAX_ROUNDS} rounds that still had a ${[...blocking].join(" or ")} finding: ask the user whether this may go out as it is (then add a "${SKIP_TRAILER}: <their reason>" trailer to the commits after it) or should be reviewed as a new cycle (\`npm run review:agy -- --next-cycle\`).`;
  if (revOrNull(cwd, "merge-base", "--is-ancestor", String(last.head), "HEAD") === null) {
    return {
      problem: `HEAD no longer contains ${String(last.head).slice(0, 7)}, the commit round ${last.round} reviewed (rebased or amended).`,
      // The trailer cannot help here: the rewritten commits have no "after" to carry it.
      fix: exhausted
        ? `Round ${last.round} ended a cycle of ${MAX_ROUNDS} rounds that still had a ${[...blocking].join(" or ")} finding, and the branch was rewritten since: ask the user whether to review it again as a new cycle over the whole branch (\`npm run review:agy -- --next-cycle\`).`
        : `${run[0].toUpperCase()}${run.slice(1)}; it starts a new cycle over the whole branch.`,
    };
  }
  const fixedBlocking = dispositions.some(
    (d) => d.round === last.round && d.disposition === "fixed" && blocking.has(d.severity),
  );
  const next = exhausted ? askUser : `Run the next round: ${run}.`;
  const trailer = new RegExp(`^${SKIP_TRAILER}:[ \\t]*\\S`, "m");
  const after = git(cwd, "rev-list", `${last.head}..HEAD`, `^${base}`).split("\n").filter(Boolean);
  // In an exhausted cycle, a fixed finding passes only once the user's trailer is on a commit.
  const userAccepted =
    exhausted && after.some((c) => trailer.test(git(cwd, "log", "-1", "--format=%B", c)));
  if (fixedBlocking && !userAccepted) {
    return {
      problem: `the fixes for round ${last.round}'s ${[...blocking].join(", ")} findings have not been checked by agy.`,
      fix: next,
    };
  }
  // Not --first-parent: commits merged in from another branch, and edits made in a merge commit,
  // count too. Commits already on the base do not.
  const unreviewed = after
    .filter((c) => changedBy(cwd, c).some(isCodePath))
    .filter((c) => !trailer.test(git(cwd, "log", "-1", "--format=%B", c)));
  if (unreviewed.length === 0) return undefined;
  return {
    problem: `code commits after round ${last.round} that agy has not seen: ${unreviewed.map((c) => c.slice(0, 7)).join(", ")}.`,
    fix: exhausted
      ? next
      : `${next} A commit that only fixes a low finding of round ${last.round}, or only applies a reviewer's small, exact fix, may instead carry a "${SKIP_TRAILER}: <reason>" trailer.`,
  };
}
