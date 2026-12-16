#!/usr/bin/env node
// Checks that the laws the oracles state are the laws a maintainer approved in oracles/laws.lock.json.
//   node scripts/oracle-laws.mjs           exit 1 and list every difference
//   node scripts/oracle-laws.mjs --print   print the stated laws in the lock file's format
// There is no --write: the lock changes only through an edit that the safety gate asks about.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startVitest } from "vitest/node";

const LOCK = "oracles/laws.lock.json";
const ADR = "docs/adr/0017-approve-laws-through-a-lock-file.md";
const FIELDS = ["statement", "authority", "limits"];
const RECORDER = fileURLToPath(new URL("./oracle-laws-recorder.mjs", import.meta.url));

function parseArgs(argv) {
  const args = { print: false, root: path.resolve(path.dirname(RECORDER), "..") };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--print") args.print = true;
    else if (argv[i] === "--root" && argv[i + 1] !== undefined) args.root = path.resolve(argv[++i]);
    else throw new Error(`unknown argument: ${argv[i]}`);
  }
  return args;
}

async function statedLaws(root) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "pr-storyboard-laws-"));
  const out = path.join(dir, "laws.jsonl");
  writeFileSync(out, "");
  process.env.ORACLE_LAWS_OUT = out;
  let vitest;
  try {
    vitest = await startVitest("test", [], {
      root,
      config: path.join(root, "vitest.oracle.config.ts"),
      setupFiles: [RECORDER],
      watch: false,
      passWithNoTests: true,
      reporters: [],
    });
    if (vitest === undefined) throw new Error("cannot read the laws: Vitest did not start");
    const failed = vitest.state
      .getFiles()
      .filter((file) => file.result?.state === "fail")
      .map((file) => {
        const reason = file.result?.errors?.map((error) => error.message).join("; ");
        return `${path.relative(root, file.filepath)}: ${reason || "failed to load"}`;
      });
    if (failed.length > 0) throw new Error(`cannot read the laws of\n  ${failed.join("\n  ")}`);
    const unhandled = vitest.state.getUnhandledErrors();
    if (unhandled.length > 0) {
      const reasons = unhandled.map((error) => error?.message ?? String(error));
      throw new Error(`cannot read the laws: ${reasons.join("; ")}`);
    }
    const records = readFileSync(out, "utf8")
      .split("\n")
      .filter((line) => line !== "")
      .map((line) => JSON.parse(line));
    return toLock(checkedRecords(records, root));
  } finally {
    await vitest?.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

function checkedRecords(records, root) {
  const files = new Map();
  return records.map(({ id, file, law }) => {
    const where = path.relative(root, file);
    if (typeof id !== "string") throw new Error(`an oracle in ${where} has no string id`);
    if (files.has(id)) {
      throw new Error(`two oracles state law "${id}": ${files.get(id)} and ${where}`);
    }
    files.set(id, where);
    for (const field of FIELDS) {
      if (typeof law?.[field] !== "string") {
        throw new Error(`law "${id}" in ${where} must state ${field} as a string`);
      }
    }
    return { ...law, id };
  });
}

function toLock(laws) {
  return laws
    .map((law) => ({ id: law.id, ...Object.fromEntries(FIELDS.map((f) => [f, law[f]])) }))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

function approvedLaws(root) {
  const lockPath = path.join(root, LOCK);
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(lockPath, "utf8"));
  } catch (error) {
    throw new Error(`cannot read ${LOCK}: ${error.message}`);
  }
  const valid =
    Array.isArray(parsed) &&
    parsed.every(
      (law) =>
        typeof law?.id === "string" && FIELDS.every((field) => typeof law[field] === "string"),
    );
  if (!valid) throw new Error(`${LOCK} must be a list of { id, ${FIELDS.join(", ")} } strings`);
  const seen = new Set();
  for (const { id } of parsed) {
    if (seen.has(id)) throw new Error(`${LOCK} approves law "${id}" twice`);
    seen.add(id);
  }
  return parsed;
}

function differences(approved, stated) {
  const byId = (laws) => new Map(laws.map((law) => [law.id, law]));
  const was = byId(approved);
  const now = byId(stated);
  const ids = [...new Set([...was.keys(), ...now.keys()])].sort();
  return ids.flatMap((id) => {
    const before = was.get(id);
    const after = now.get(id);
    if (before === undefined) return [`+ ${id}: a new law, not approved yet`];
    if (after === undefined) return [`- ${id}: an approved law no oracle states any more`];
    return FIELDS.filter((field) => before[field] !== after[field]).map(
      (field) =>
        `~ ${id}: ${field} changed\n    approved: ${before[field]}\n    stated:   ${after[field]}`,
    );
  });
}

async function main() {
  const { print, root } = parseArgs(process.argv.slice(2));
  const stated = await statedLaws(root);
  if (print) {
    process.stdout.write(`${JSON.stringify(stated, null, 2)}\n`);
    return 0;
  }
  const found = differences(approvedLaws(root), stated);
  if (found.length === 0) {
    console.log(`oracle-laws: ${stated.length} laws match ${LOCK}`);
    return 0;
  }
  console.error(
    [
      `Blocked: the oracles state laws that differ from the approved ones in ${LOCK}.`,
      ...found.map((line) => `  ${line}`),
      "Fix: Keep the approved laws. Strengthen an oracle only through its histories, model, check, or calibrations.",
      `     To change a law, get a maintainer's approval, then write the output of \`node scripts/oracle-laws.mjs --print\` to ${LOCK}.`,
      `See: ${ADR}`,
    ].join("\n"),
  );
  return 1;
}

try {
  process.exitCode = await main();
} catch (error) {
  console.error(`oracle-laws: ${error.message}`);
  process.exitCode = 1;
}
