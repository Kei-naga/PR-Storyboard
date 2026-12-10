import { spawn } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const require = createRequire(import.meta.url);
const oracleGapsEntry = path.resolve(
  path.dirname(require.resolve("@tanstack/oracles/package.json")),
  "oracle-gaps/index.mjs",
);

function collectOracleFiles(dir) {
  const found = [];
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    const stats = statSync(full);
    if (stats.isDirectory()) {
      found.push(...collectOracleFiles(full));
    } else if (entry.includes("oracle") && entry.endsWith(".test.ts")) {
      found.push(full);
    }
  }
  return found;
}

function discoverOwnedSources(oraclesDir) {
  const sources = new Set();
  const ownsPattern = /owns\s*:\s*\[([^\]]*)\]/g;
  const stringPattern = /["']([^"']+)["']/g;

  for (const file of collectOracleFiles(oraclesDir)) {
    const content = readFileSync(file, "utf8");
    for (const match of content.matchAll(ownsPattern)) {
      const list = match[1] ?? "";
      for (const entry of list.matchAll(stringPattern)) {
        const raw = entry[1];
        if (!raw) continue;
        const filePath = raw.split("#")[0];
        if (filePath) sources.add(filePath);
      }
    }
  }
  return [...sources].sort();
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

args.push(...passthroughArgs);

const child = spawn(process.execPath, [oracleGapsEntry, ...args], {
  stdio: ["inherit", "pipe", "pipe"],
});

let resultsPath = "";
let doneLine = "";

function handleChunk(stream, chunk) {
  const text = chunk.toString("utf8");
  stream.write(text);
  for (const line of text.split(/\r?\n/)) {
    const resultsMatch = line.match(/^oracle-gaps: note results (.+)$/);
    if (resultsMatch?.[1]) {
      resultsPath = resultsMatch[1].trim();
    }
    if (line.startsWith("oracle-gaps: done ")) {
      doneLine = line.trim();
    }
  }
}

child.stdout.on("data", (chunk) => handleChunk(process.stdout, chunk));
child.stderr.on("data", (chunk) => handleChunk(process.stderr, chunk));

child.on("close", (code) => {
  if (code !== 0) {
    process.exit(code ?? 1);
  }

  // oracle-gaps exits 0 even when gaps remain or baseline fails; fail explicitly here so CI catches regressions.
  if (!doneLine.startsWith("oracle-gaps: done completed, 0 gaps,")) {
    console.error(`Expected 0 gaps from oracle-gaps, got: ${doneLine || "(no done line)"}`);
    process.exit(1);
  }

  if (resultsPath) {
    const report = JSON.parse(readFileSync(resultsPath, "utf8"));
    const failedBaseline = (report.baseline ?? []).filter((entry) => entry.failed > 0);
    const diagnostics = report.typecheck?.diagnostics ?? [];
    const nondeterministic = report.nondeterministic ?? [];
    if (
      report.provisional ||
      failedBaseline.length > 0 ||
      diagnostics.length > 0 ||
      nondeterministic.length > 0
    ) {
      console.error("oracle-gaps completed with baseline, determinism, or typecheck issues.");
      process.exit(1);
    }
  }
});
