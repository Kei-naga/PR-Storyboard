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
// Returns { line, warning }, where warning is set when the user should see it too.
function dependencyState() {
  const pkg = readJson("package.json");
  const lock = readJson("package-lock.json");
  const notChecked =
    pkg === null
      ? "cannot read package.json"
      : lock === null
        ? "cannot read package-lock.json"
        : typeof lock.packages !== "object" ||
            lock.packages === null ||
            Array.isArray(lock.packages)
          ? "package-lock.json has no packages map; regenerate it with npm 7 or later"
          : null;
  if (notChecked !== null) {
    return {
      line: `Dependencies: not checked (${notChecked})`,
      warning: `dependencies not checked: ${notChecked}.`,
    };
  }
  const problems = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }).flatMap((name) => {
    // A valid npm name also keeps the path below inside node_modules.
    if (!/^(@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/.test(name)) {
      return [`${name} is not a valid package name`];
    }
    const wanted = lock.packages[`node_modules/${name}`]?.version;
    if (wanted === undefined) return [`${name} is not in package-lock.json`];
    const installed = readJson(`node_modules/${name}/package.json`)?.version;
    if (installed === undefined) return [`${name} is not installed`];
    if (installed !== wanted) {
      return [`${name} ${installed} is installed but package-lock.json wants ${wanted}`];
    }
    return [];
  });
  if (problems.length === 0) return { line: "Dependencies: match package-lock.json" };
  return {
    line: `Dependencies: ${problems.join("; ")}. Run \`npm ci\` before any check.`,
    warning: `${problems.join("; ")}. Run \`npm ci\`.`,
  };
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

const dependencies = dependencyState();
const output = {
  hookSpecificOutput: {
    hookEventName: "SessionStart",
    additionalContext: ["Session start state:", dependencies.line, ...branchLines()].join("\n"),
  },
};
if (dependencies.warning !== undefined)
  output.systemMessage = `session-start: ${dependencies.warning}`;
process.stdout.write(JSON.stringify(output));
