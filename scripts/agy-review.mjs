// Pre-PR review of the current branch by a model of another family (agy), one round per run.
// See docs/adr/0014-pre-pr-cross-model-review.md and .agents/skills/agy-review/SKILL.md.
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  blockingIn,
  FULL_EFFORT,
  git as gitIn,
  isLight,
  LIGHT_EFFORT,
  LIGHT_FROM_ROUND,
  MAX_ROUNDS,
  nextRound,
  openFindings,
  previousRounds,
  readDispositions,
  SEVERITIES,
  SKIP_TRAILER,
  stateDir,
} from "./agy-review-state.mjs";

// Recall dropped to zero on a 14k-line change in our ReviewBench run; ask for a split well before.
const LARGE_CHANGE_LINES = 5000;

const FINDINGS_SCHEMA = {
  type: "object",
  properties: {
    findings: {
      type: "array",
      items: {
        type: "object",
        properties: {
          file: { type: "string", description: "Repository-relative path, forward slashes" },
          start_line: { type: "integer", description: "Start line in the file at HEAD" },
          end_line: { type: "integer", description: "End line in the file at HEAD" },
          severity: { type: "string", enum: SEVERITIES },
          message: { type: "string", description: "What is wrong and why it matters" },
        },
        required: ["file", "start_line", "end_line", "severity", "message"],
      },
    },
  },
  required: ["findings"],
};

function usage(exitCode) {
  console.log(`usage: npm run review:agy -- [--base <ref>] [--model <id>] [--next-cycle] [--reset]

Runs one review round of HEAD against the merge base with <ref> (default origin/main).
State lives in ${"$"}(git rev-parse --git-path agy-review)/<branch slug>/, where the slug is the
branch name with each run of characters other than ASCII letters, digits, "_", "." and "-" as "_":
  round-<n>.json       findings of round n (written by this script)
  dispositions.json    your decision on each finding (read by later rounds)
Rounds come in cycles. The first cycle reviews the whole branch; a commit made after a cycle ends
starts the next cycle, which reviews only the change since the last reviewed commit.
From round ${LIGHT_FROM_ROUND} of a cycle on, agy runs at --effort ${LIGHT_EFFORT} (not ${FULL_EFFORT}), and only a
critical or high finding continues the cycle. A cycle gets at most ${MAX_ROUNDS} rounds; if its last
round still has such a finding, the user decides: --next-cycle reviews what came after as a new
cycle. --reset starts the branch over.
Before git push or gh pr create, the safety-gate hook requires a round that saw the branch's code
changes, or a "${SKIP_TRAILER}: <reason>" trailer on each commit after the last round.`);
  process.exit(exitCode);
}

function parseArgs(argv) {
  const args = { base: "origin/main", model: undefined, reset: false, nextCycle: false };
  const value = (i, flag) => {
    const v = argv[i];
    if (v === undefined || v.startsWith("-")) {
      console.error(`${flag} needs a value`);
      usage(2);
    }
    return v;
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--base") args.base = value(++i, a);
    else if (a === "--model") args.model = value(++i, a);
    else if (a === "--reset") args.reset = true;
    else if (a === "--next-cycle") args.nextCycle = true;
    else if (a === "--help" || a === "-h") usage(0);
    else {
      console.error(`unknown argument: ${a}`);
      usage(2);
    }
  }
  return args;
}

const git = (...args) => gitIn(process.cwd(), ...args);

function describeEarlierFindings(dispositions) {
  const dismissed = dispositions.filter((d) => d.disposition === "dismissed");
  const fixed = dispositions.filter((d) => d.disposition === "fixed");
  const line = (d) => `- ${d.file}:${d.start_line} [${d.severity}] ${d.message}`;
  let text = "";
  if (fixed.length > 0) {
    text += `\nEarlier rounds raised these and the author changed the code for them. Check that each fix is correct and complete; report a finding only if it is not:\n${fixed.map(line).join("\n")}\n`;
  }
  if (dismissed.length > 0) {
    text += `\nEarlier rounds raised these and the author dismissed them for the reason given. Do not raise them again unless you have evidence the reason is wrong, and then say what that evidence is:\n${dismissed.map((d) => `${line(d)}\n  reason: ${d.reason}`).join("\n")}\n`;
  }
  return text;
}

function describeScope({ mergeBase, since, head }) {
  if (since === mergeBase) {
    return `The change is everything from the merge base ${mergeBase} to HEAD ${head}: inspect it with
\`git diff ${mergeBase}...HEAD\` and read whatever surrounding code you need.`;
  }
  return `Earlier rounds already reviewed the branch up to ${since}. Review only the change from ${since}
to HEAD ${head}: inspect it with \`git diff ${since} HEAD\`. Use the rest of the branch
(\`git diff ${mergeBase}...${since}\`) and other code only as context, and report a problem there only
if this change introduces or worsens it.`;
}

function buildPrompt({ mergeBase, since, head, dispositions }) {
  return `Review the change on the current branch of this repository before it becomes a pull request.
${describeScope({ mergeBase, since, head })}

This repository states its rules and promises in AGENTS.md, docs/CONCEPT.md, docs/adr/ and the laws
in oracles/. Treat a change that breaks one of them as a defect.

Rules for this review:
- Do not modify, create or delete any file, and do not run builds, installs or tests.
- Do not use the network or search the web; review only from the repository.
- Report real problems introduced or worsened by this change: bugs, security issues, data loss,
  broken contracts or callers, regressions, concurrency and error-handling defects, and violations
  of the repository rules above. Skip pure style nits.
- Severity: critical/high for defects that break behavior, security or data; medium for real but
  contained defects such as missing error handling or an unhandled edge case; low for minor issues.
- For each finding give the repository-relative path (forward slashes), the start and end line in
  the file at HEAD, a severity, and a message that says what is wrong and why it matters.
- If there are no real problems, return an empty findings list.
${describeEarlierFindings(dispositions)}
Your final answer must be only the JSON object matching the required schema.`;
}

// agy runs the workspace hooks in .agents/hooks.json even under -p, and the Stop hook there runs
// `npm run check` and tells the agent to fix failures, which turns a read-only reviewer into an
// editor. Neither a flag nor a session --settings override turns workspace hooks off, so agy
// reviews a throwaway checkout of HEAD that has no workspace hooks.
const WORKSPACE_HOOKS = [".agents/hooks.json", ".agents/hooks"];

function createReviewCheckout(head) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "agy-review-"));
  try {
    git("worktree", "add", "--quiet", "--detach", dir, head);
    for (const p of WORKSPACE_HOOKS) rmSync(path.join(dir, p), { recursive: true, force: true });
  } catch (e) {
    removeReviewCheckout(dir);
    throw e;
  }
  return dir;
}

function removeReviewCheckout(dir) {
  try {
    git("worktree", "remove", "--force", dir);
  } catch {
    // Best effort: a cleanup failure must not hide the error that led here.
    try {
      rmSync(dir, { recursive: true, force: true });
      git("worktree", "prune");
    } catch (e) {
      console.warn(`agy-review: could not remove ${dir}: ${e.message}`);
    }
  }
}

let activeChild;
let interrupted;
const exitFor = (signal) => (signal === "SIGINT" ? 130 : 143);

function runAgy({ prompt, schemaFile, model, effort, cwd }) {
  const args = ["-p", prompt, "--output-format", "json", "--json-schema", schemaFile];
  args.push("--effort", effort, "--sandbox", "--print-timeout", "1800s");
  if (model) args.push("--model", model);
  return new Promise((resolve, reject) => {
    const child = spawn("agy", args, { cwd, windowsHide: true });
    activeChild = child;
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => {
      out += d;
    });
    child.stderr.on("data", (d) => {
      err += d;
    });
    child.on("error", (e) =>
      reject(new Error(`could not start agy (${e.message}); is it installed and on PATH?`)),
    );
    child.on("close", (code) => {
      // --output-format json prints the result as one JSON line; anything else is a failure.
      const result = out
        .split("\n")
        .map((l) => l.trim())
        .filter((l) => l.startsWith("{"))
        .map((l) => {
          try {
            return JSON.parse(l);
          } catch {
            return undefined;
          }
        })
        .find((j) => j && "status" in j);
      if (code !== 0 || !result) {
        reject(new Error(`agy exited ${code} without a usable result\n${err}\n${out}`.trim()));
        return;
      }
      resolve(result);
    });
  });
}

function parseFindings(result) {
  if (result.status !== "SUCCESS") throw new Error(`agy status ${result.status}`);
  const text = String(result.response ?? "");
  let findings;
  try {
    ({ findings } = JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1)));
  } catch {
    findings = undefined;
  }
  if (!Array.isArray(findings)) {
    throw new Error(`agy did not answer with a findings list; its answer was:\n${text}`);
  }
  return findings.map((f, i) => ({
    id: i + 1,
    file: String(f.file).replace(/\\/g, "/").replace(/^\.\//, ""),
    start_line: f.start_line,
    end_line: f.end_line ?? f.start_line,
    severity: SEVERITIES.includes(f.severity) ? f.severity : "medium",
    message: f.message,
  }));
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const branch = git("rev-parse", "--abbrev-ref", "HEAD");
  // State is kept per branch; a detached HEAD would start a new state on every commit.
  if (branch === "HEAD") {
    console.error("agy-review: HEAD is detached; check out the branch you will open the PR from.");
    process.exit(2);
  }
  const head = git("rev-parse", "HEAD");
  const dir = stateDir(process.cwd(), branch);

  if (args.reset) rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });

  const done = previousRounds(dir);
  const mergeBase = git("merge-base", args.base, "HEAD");
  if (mergeBase === head) {
    console.error(`agy-review: HEAD has no commits beyond ${args.base}; nothing to review.`);
    process.exit(2);
  }
  const { round, cycle, roundInCycle, since, exhausted } = nextRound(
    process.cwd(),
    dir,
    mergeBase,
    {
      nextCycle: args.nextCycle,
    },
  );
  if (exhausted) {
    console.error(
      `agy-review: cycle ${cycle - 1} ran ${MAX_ROUNDS} rounds and its last one still calls for another. Stop and ask the user: what is left may go out with a "${SKIP_TRAILER}: <their reason>" trailer, or --next-cycle reviews it as a new cycle.`,
    );
    process.exit(3);
  }
  const effort = isLight(roundInCycle) ? LIGHT_EFFORT : FULL_EFFORT;
  if (since === head) {
    console.error(
      `agy-review: round ${round - 1} already reviewed HEAD and its cycle is over; nothing new to review.`,
    );
    process.exit(2);
  }
  if (git("status", "--porcelain") !== "") {
    console.warn("agy-review: uncommitted changes are not reviewed; only committed HEAD is.");
  }
  const changed = git("diff", "--numstat", since, "HEAD")
    .split("\n")
    .filter(Boolean)
    .reduce((sum, l) => sum + (Number(l.split("\t")[0]) || 0) + (Number(l.split("\t")[1]) || 0), 0);
  if (changed > LARGE_CHANGE_LINES) {
    console.warn(
      `agy-review: ${changed} changed lines (> ${LARGE_CHANGE_LINES}); review quality drops on changes this large. Consider splitting the pull request.`,
    );
  }

  const dispositions = readDispositions(dir, done);
  // Every earlier round, not just the last: an overwritten dispositions.json must not drop them.
  const open = openFindings(dir, done, dispositions);
  if (open.length > 0) {
    console.error(
      `agy-review: record a disposition for every earlier finding in ${path.join(dir, "dispositions.json")} first (missing round:id ${open.join(", ")}).`,
    );
    process.exit(4);
  }

  const schemaFile = path.join(dir, "schema.json");
  writeFileSync(schemaFile, JSON.stringify(FINDINGS_SCHEMA));
  console.log(
    `agy-review: round ${round} (cycle ${cycle}, ${roundInCycle}/${MAX_ROUNDS}, effort ${effort}) on ${branch} (${changed} changed lines since ${since.slice(0, 7)})`,
  );
  const started = Date.now();
  const checkout = createReviewCheckout(head);
  // A signal would end the process before finally runs. Instead stop agy and let runAgy reject when
  // it has exited (so the checkout is no longer held open), then finally removes the checkout.
  const onSignal = (signal) => {
    interrupted = signal;
    activeChild?.kill();
  };
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);
  let result;
  try {
    result = await runAgy({
      prompt: buildPrompt({ mergeBase, since, head, dispositions }),
      schemaFile,
      model: args.model,
      effort,
      cwd: checkout,
    });
  } finally {
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
    removeReviewCheckout(checkout);
  }
  if (interrupted) process.exit(exitFor(interrupted));
  const findings = parseFindings(result);

  const record = {
    round,
    cycle,
    round_in_cycle: roundInCycle,
    since,
    branch,
    base: args.base,
    merge_base: mergeBase,
    head,
    model: args.model ?? "agy default",
    effort,
    duration_ms: Date.now() - started,
    usage: result.usage,
    findings,
  };
  const outFile = path.join(dir, `round-${round}.json`);
  writeFileSync(outFile, `${JSON.stringify(record, null, 2)}\n`);

  for (const f of findings) {
    console.log(
      `#${f.id} [${f.severity}] ${f.file}:${f.start_line}-${f.end_line}\n   ${f.message}`,
    );
  }
  const continuing = blockingIn(roundInCycle);
  const blocking = findings.filter((f) => continuing.has(f.severity)).length;
  console.log(
    `agy-review: ${findings.length} findings, ${blocking} that call for another round (${[...continuing].join("/")}); ${result.usage?.total_tokens ?? "?"} tokens; saved ${outFile}`,
  );
  if (findings.length > 0) {
    console.log(
      `agy-review: record a disposition for each in ${path.join(dir, "dispositions.json")}`,
    );
  }
}

main().catch((e) => {
  if (interrupted) process.exit(exitFor(interrupted));
  console.error(`agy-review: ${e.message}`);
  process.exit(1);
});
