#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

const projectDir = process.env.CLAUDE_PROJECT_DIR ?? process.cwd();

function git(...args) {
  try {
    return execFileSync("git", args, {
      cwd: projectDir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return null;
  }
}

function readJson(file) {
  try {
    return JSON.parse(readFileSync(path.join(projectDir, file), "utf8"));
  } catch {
    return null;
  }
}

// Direct dependencies only: enough to catch a fresh worktree or a lockfile that moved on.
function dependencyProblems() {
  const pkg = readJson("package.json");
  const lock = readJson("package-lock.json");
  if (pkg === null || lock === null) return [];
  return Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }).flatMap((name) => {
    const wanted = lock.packages?.[`node_modules/${name}`]?.version;
    const installed = readJson(`node_modules/${name}/package.json`)?.version;
    if (installed === undefined) return [`${name} is not installed`];
    if (wanted !== undefined && installed !== wanted) {
      return [`${name} ${installed} is installed but package-lock.json wants ${wanted}`];
    }
    return [];
  });
}

// Compares with the last fetched origin/main: fetching here would make every start slow or fail offline.
function branchLines() {
  const base = git("rev-parse", "--verify", "--quiet", "origin/main") ? "origin/main" : "main";
  const [behind, ahead] = (
    git("rev-list", "--left-right", "--count", `${base}...HEAD`) ?? ""
  ).split(/\s+/);
  const changed = (git("status", "--porcelain") ?? "").split("\n").filter(Boolean).length;
  return [
    `Branch: ${git("branch", "--show-current") || "(detached HEAD)"}` +
      (ahead === undefined ? "" : `, ${ahead} ahead and ${behind} behind ${base}`) +
      `, ${changed} uncommitted file${changed === 1 ? "" : "s"}`,
    "Recent commits:",
    git("log", "--oneline", "-10") ?? "(none)",
  ];
}

const problems = dependencyProblems();
const dependencyLine =
  problems.length === 0
    ? "Dependencies: match package-lock.json"
    : `Dependencies: ${problems.join("; ")}. Run \`npm ci\` before any check.`;

const output = {
  hookSpecificOutput: {
    hookEventName: "SessionStart",
    additionalContext: ["Session start state:", dependencyLine, ...branchLines()].join("\n"),
  },
};
if (problems.length > 0)
  output.systemMessage = `session-start: ${problems.join("; ")}. Run \`npm ci\`.`;
process.stdout.write(JSON.stringify(output));
