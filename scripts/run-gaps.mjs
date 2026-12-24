import { spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { discoverOwnedSources } from "./owned-sources.mjs";

const require = createRequire(import.meta.url);
const oracleGapsEntry = path.resolve(
  path.dirname(require.resolve("@tanstack/oracles/package.json")),
  "oracle-gaps/index.mjs",
);

function hasJsonFiles(dir) {
  if (!existsSync(dir)) return false;
  return readdirSync(dir).some((entry) => entry.endsWith(".json"));
}

const passthroughArgs = process.argv.slice(2);
const hasFlag = (name) =>
  passthroughArgs.some((arg) => arg === `--${name}` || arg.startsWith(`--${name}=`));

const args = ["--package", ".", "--config", "vitest.oracle.config.ts"];

if (!hasFlag("source")) {
  const sources = discoverOwnedSources(path.resolve("oracles"));
  if (sources.length === 0) {
    console.error("No owned sources declared in oracles/**/*oracle*.test.ts.");
    process.exit(1);
  }
  args.push("--source", sources.join(","));
}

if (!hasFlag("seed")) {
  args.push("--seed", "42");
}

const defaultMutantsDir = path.resolve("oracles/mutants");
if (!hasFlag("mutants") && hasJsonFiles(defaultMutantsDir)) {
  args.push("--mutants", "oracles/mutants");
}

args.push(...passthroughArgs);

const child = spawn(process.execPath, [oracleGapsEntry, ...args], {
  stdio: ["inherit", "pipe", "pipe"],
});

let resultsPath = "";
let doneLine = "";

function inspectLine(line) {
  const resultsMatch = line.match(/^oracle-gaps: note results (.+)$/);
  if (resultsMatch?.[1]) {
    resultsPath = resultsMatch[1].trim();
  }
  if (line.startsWith("oracle-gaps: done ")) {
    doneLine = line.trim();
  }
}

function createLineBuffer(stream) {
  let pending = "";
  return {
    push(chunk) {
      const text = chunk.toString("utf8");
      stream.write(text);
      const combined = pending + text;
      const lines = combined.split(/\r?\n/);
      pending = lines.pop() ?? "";
      for (const line of lines) {
        inspectLine(line);
      }
    },
    flush() {
      if (pending.length > 0) {
        inspectLine(pending);
        pending = "";
      }
    },
  };
}

const stdoutBuffer = createLineBuffer(process.stdout);
const stderrBuffer = createLineBuffer(process.stderr);

child.stdout.on("data", (chunk) => stdoutBuffer.push(chunk));
child.stderr.on("data", (chunk) => stderrBuffer.push(chunk));

child.on("close", (code) => {
  stdoutBuffer.flush();
  stderrBuffer.flush();

  if (code !== 0) {
    process.exit(code ?? 1);
  }

  // Fail closed when results.json cannot be located rather than skipping report checks.
  if (!resultsPath) {
    console.error("oracle-gaps did not emit a results.json path; refusing to treat run as passed.");
    process.exit(1);
  }

  let report;
  try {
    report = JSON.parse(readFileSync(resultsPath, "utf8"));
  } catch (error) {
    console.error(`Failed to read oracle-gaps report at ${resultsPath}:`, error);
    process.exit(1);
  }

  const hasValidShape =
    report !== null &&
    typeof report === "object" &&
    typeof report.provisional === "boolean" &&
    Array.isArray(report.baseline) &&
    Array.isArray(report.results) &&
    Array.isArray(report.nondeterministic) &&
    Array.isArray(report.typecheck?.diagnostics);

  if (!hasValidShape) {
    console.error(`oracle-gaps report at ${resultsPath} is missing required fields or malformed.`);
    process.exit(1);
  }

  const failedBaseline = report.baseline.filter(
    (entry) =>
      typeof entry?.failed !== "number" ||
      typeof entry?.skipped !== "number" ||
      entry.failed > 0 ||
      entry.skipped > 0,
  );
  const diagnostics = report.typecheck.diagnostics;
  const nondeterministic = report.nondeterministic;
  const nonKilled = report.results.filter((entry) => entry?.outcome !== "killed");
  const unowned = report.results.filter((entry) => entry?.outcome === "unowned");

  if (
    report.baseline.length === 0 ||
    report.results.length === 0 ||
    report.provisional ||
    failedBaseline.length > 0 ||
    diagnostics.length > 0 ||
    nondeterministic.length > 0 ||
    nonKilled.length > 0 ||
    !doneLine.startsWith("oracle-gaps: done completed, 0 gaps,")
  ) {
    console.error(
      `oracle-gaps check failed: results=${report.results.length}, nonKilled=${nonKilled.length} (unowned=${unowned.length}), provisional=${report.provisional}, failedBaseline=${failedBaseline.length}, nondeterministic=${nondeterministic.length}, typeDiagnostics=${diagnostics.length}, doneLine=${doneLine || "(missing)"}`,
    );
    process.exit(1);
  }
});
