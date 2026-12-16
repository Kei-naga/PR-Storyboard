import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const HOOK_MAX_BUFFER = 32 * 1024 * 1024;

const AGY_EXTRA_PROTECTED_DIRS = [".agent", "_agents", "_agent"];
const AGY_EXTRA_PROTECTED_ROOT_FILES = new Set(["gemini.md"]);

const PATH_ARG_KEYS = ["Path", "path", "TargetFile", "targetFile", "file_path"];
const COMMAND_ARG_KEYS = ["CommandLine", "commandLine", "command"];

export function readStdinJson() {
  try {
    const raw = fs.readFileSync(0, "utf8");
    if (!raw.trim()) return {};
    const parsed = JSON.parse(raw);
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

export function writeJson(payload) {
  process.stdout.write(`${JSON.stringify(payload)}\n`);
}

export function resolveProjectDir(importMetaUrl) {
  // Canonicalize so Windows drive-letter casing matches fs.realpathSync.native (required by Vitest).
  return resolveCanonicalPath(path.resolve(path.dirname(fileURLToPath(importMetaUrl)), "..", ".."));
}

function realpath(targetPath) {
  return typeof fs.realpathSync.native === "function"
    ? fs.realpathSync.native(targetPath)
    : fs.realpathSync(targetPath);
}

export function resolveCanonicalPath(targetPath) {
  const resolved = path.resolve(targetPath);
  const trailingSegments = [];
  let current = resolved;

  while (true) {
    try {
      const canonical = realpath(current);
      return trailingSegments.length === 0
        ? canonical
        : path.join(canonical, ...trailingSegments.reverse());
    } catch {
      const parent = path.dirname(current);
      if (parent === current) {
        return resolved;
      }
      trailingSegments.push(path.basename(current));
      current = parent;
    }
  }
}

export function toRepoRelativePosix(projectDir, rawPath, baseDir) {
  if (typeof rawPath !== "string" || rawPath.trim() === "") {
    return null;
  }
  const effectiveBase = typeof baseDir === "string" && baseDir.trim() !== "" ? baseDir : projectDir;
  const resolvedTarget = path.isAbsolute(rawPath) ? rawPath : path.resolve(effectiveBase, rawPath);
  const rootReal = resolveCanonicalPath(projectDir);
  const targetReal = resolveCanonicalPath(resolvedTarget);
  const rel = path.relative(rootReal, targetReal);

  if (rel === "" || rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    return null;
  }
  return rel.split(path.sep).join("/");
}

// Same rule as .claude/hooks/safety-gate.mjs: a git worktree under the project is judged from its
// own root.
export function enclosingCheckout(dir, projectDir) {
  const rel = path.relative(projectDir, dir);
  if (rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return null;
  for (let d = dir; path.relative(projectDir, d) !== ""; d = path.dirname(d)) {
    if (fs.existsSync(path.join(d, ".git"))) return d;
  }
  return projectDir;
}

function firstNonEmptyString(obj, keys) {
  if (obj === null || typeof obj !== "object" || Array.isArray(obj)) {
    return null;
  }
  for (const key of keys) {
    const value = obj[key];
    if (typeof value === "string" && value.trim() !== "") {
      return value;
    }
  }
  return null;
}

export function extractEditedPath(toolArgs) {
  return firstNonEmptyString(toolArgs, PATH_ARG_KEYS);
}

export function extractCommandLine(toolArgs) {
  return firstNonEmptyString(toolArgs, COMMAND_ARG_KEYS);
}

export function isAgyExtraProtectedPath(relPosix) {
  const normalized = relPosix.toLowerCase();
  if (AGY_EXTRA_PROTECTED_ROOT_FILES.has(normalized)) {
    return true;
  }
  return AGY_EXTRA_PROTECTED_DIRS.some(
    (dir) => normalized === dir || normalized.startsWith(`${dir}/`),
  );
}

export function readPackageJson(projectDir) {
  const pkgPath = path.join(projectDir, "package.json");
  try {
    const raw = fs.readFileSync(pkgPath, "utf8");
    const parsed = JSON.parse(raw);
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function runNodeScript(scriptPath, cwd, { input, env } = {}) {
  return spawnSync(process.execPath, [scriptPath], {
    cwd,
    input,
    env: env ?? process.env,
    encoding: "utf8",
    shell: false,
    maxBuffer: HOOK_MAX_BUFFER,
  });
}

function findNpmCliPath() {
  const npmExec = process.env.npm_execpath;
  if (typeof npmExec === "string" && /\.(?:c|m)?js$/i.test(npmExec) && fs.existsSync(npmExec)) {
    return npmExec;
  }

  const nodeDirs = new Set([
    path.dirname(process.execPath),
    path.dirname(resolveCanonicalPath(process.execPath)),
  ]);
  const candidates = [];
  for (const nodeDir of nodeDirs) {
    candidates.push(
      path.join(nodeDir, "node_modules", "npm", "bin", "npm-cli.js"),
      path.resolve(nodeDir, "..", "lib", "node_modules", "npm", "bin", "npm-cli.js"),
    );
  }
  const direct = candidates.find((candidate) => fs.existsSync(candidate));
  if (direct) {
    return direct;
  }

  if (process.platform === "win32") {
    const where = spawnSync("where.exe", ["npm.cmd"], { encoding: "utf8", shell: false });
    if (where.status === 0 && typeof where.stdout === "string") {
      for (const line of where.stdout.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        const candidate = path.join(
          path.dirname(trimmed),
          "node_modules",
          "npm",
          "bin",
          "npm-cli.js",
        );
        if (fs.existsSync(candidate)) {
          return candidate;
        }
      }
    }
  }
  return null;
}

export function runNpm(args, cwd) {
  const npmCli = findNpmCliPath();
  // Invoke npm-cli.js directly via node so shell: true is never needed on Windows.
  if (npmCli) {
    return spawnSync(process.execPath, [npmCli, ...args], {
      cwd,
      encoding: "utf8",
      shell: false,
      maxBuffer: HOOK_MAX_BUFFER,
    });
  }
  if (process.platform === "win32") {
    const error = Object.assign(new Error("npm-cli.js not found"), { code: "ENOENT" });
    return { status: null, stdout: "", stderr: "", error };
  }
  return spawnSync("npm", args, {
    cwd,
    encoding: "utf8",
    shell: false,
    maxBuffer: HOOK_MAX_BUFFER,
  });
}

export function tailLines(text, maxLines) {
  if (typeof text !== "string" || text.length === 0) {
    return "";
  }
  const trimmed = text.replace(/(?:\r?\n)+$/, "");
  if (trimmed.length === 0) {
    return "";
  }
  return trimmed.split(/\r?\n/).slice(-maxLines).join("\n");
}
