#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

const projectDir = process.env.CLAUDE_PROJECT_DIR ?? process.cwd();

function readStdinJson() {
  try {
    const raw = readFileSync(0, "utf8");
    if (!raw.trim()) return {};
    const parsed = JSON.parse(raw);
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function gitRaw(...args) {
  try {
    return execFileSync("git", args, {
      cwd: projectDir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    return null;
  }
}

function git(...args) {
  const out = gitRaw(...args);
  return out === null ? null : out.trim();
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function parseJson(raw) {
  if (typeof raw !== "string") return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function splitNull(raw) {
  if (typeof raw !== "string" || raw.length === 0) return [];
  return raw.split("\0").filter((entry) => entry.length > 0);
}

const input = readStdinJson();
if (input.stop_hook_active === true) {
  process.exit(0);
}

const base =
  git("rev-parse", "--verify", "--quiet", "origin/main") !== null ? "origin/main" : "main";
const mergeBase = git("merge-base", base, "HEAD");
if (mergeBase === null || mergeBase === "") {
  process.exit(0);
}

const changedPaths = new Set([
  ...splitNull(gitRaw("diff", "--name-only", "-z", mergeBase)),
  ...splitNull(gitRaw("ls-files", "--others", "--exclude-standard", "-z")),
]);

const reasons = [];

const currentPkgPath = path.join(projectDir, "package.json");
const currentPkg = existsSync(currentPkgPath)
  ? parseJson(readFileSync(currentPkgPath, "utf8"))
  : null;
if (isPlainObject(currentPkg)) {
  const basePkg = parseJson(gitRaw("show", `${mergeBase}:package.json`)) ?? {};
  const baseDeps = isPlainObject(basePkg?.dependencies) ? basePkg.dependencies : {};
  const currentDeps = isPlainObject(currentPkg.dependencies) ? currentPkg.dependencies : {};
  for (const name of Object.keys(currentDeps)) {
    if (!Object.hasOwn(baseDeps, name)) {
      reasons.push(`adds dependency \`${name}\` to package.json`);
    }
  }
}

const baseSrcOutput = git("ls-tree", "--name-only", mergeBase, "src/");
const baseSrcAreas = new Set(
  (baseSrcOutput ?? "")
    .split(/\r?\n/)
    .filter((line) => line.length > 0)
    .map((line) => path.posix.basename(line)),
);
const newSrcAreas = new Set();
for (const filePath of changedPaths) {
  const match = /^src\/([^/]+)\/.+/.exec(filePath);
  if (match === null) continue;
  const area = match[1];
  if (!baseSrcAreas.has(area) && existsSync(path.join(projectDir, filePath))) {
    newSrcAreas.add(area);
  }
}
for (const area of newSrcAreas) {
  reasons.push(`adds a new area \`src/${area}/\` (docs/adr/0004-shared-core-and-packaging.md)`);
}

const HARNESS_PATH =
  /^(?:\.claude\/settings\.json|\.claude\/hooks\/.+|\.agents\/hooks\.json|\.agents\/hooks\/.+)$/;
const harnessPaths = [...changedPaths].filter((filePath) => HARNESS_PATH.test(filePath));
if (harnessPaths.length > 0) {
  reasons.push(
    `changes the agent harness: ${harnessPaths.join(", ")} (docs/adr/0012-agent-harness.md)`,
  );
}

if (reasons.length === 0) {
  process.exit(0);
}

const hasAdr = [...changedPaths].some(
  (filePath) =>
    /^docs\/adr\/[^/]+\.md$/.test(filePath) && existsSync(path.join(projectDir, filePath)),
);
if (hasAdr) {
  process.exit(0);
}

const logBody = (gitRaw("log", "--format=%B", `${mergeBase}..HEAD`) ?? "").replaceAll("\r\n", "\n");
if (/^ADR-Not-Needed:[ \t]*\S/m.test(logBody)) {
  process.exit(0);
}

const message = [
  "This branch makes a change that needs an ADR, but no ADR under docs/adr/ was added or changed:",
  ...reasons.map((reason) => `- ${reason}`),
  'Fix: Write the decision and why as a new ADR under docs/adr/ (format: docs/adr/0001-where-information-lives.md). If the change involves no design decision, confirm that with the user and record it as a commit trailer "ADR-Not-Needed: <reason>".',
  "See: docs/adr/0013-require-adr-for-design-decisions.md",
].join("\n");

process.stderr.write(`${message}\n`);
process.exit(2);
