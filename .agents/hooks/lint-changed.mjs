import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {
  extractEditedPath,
  HOOK_MAX_BUFFER,
  readPackageJson,
  readStdinJson,
  resolveProjectDir,
  runNpm,
  tailLines,
  toRepoRelativePosix,
  writeJson,
} from "./lib.mjs";

function runBiomeFallback(projectDir, targetPath) {
  const biomeJs = path.join(projectDir, "node_modules", "@biomejs", "biome", "bin", "biome");
  const biomeArgs = [
    "check",
    "--write",
    "--files-ignore-unknown=true",
    "--no-errors-on-unmatched",
    targetPath,
  ];
  if (fs.existsSync(biomeJs)) {
    return spawnSync(process.execPath, [biomeJs, ...biomeArgs], {
      cwd: projectDir,
      encoding: "utf8",
      shell: false,
      maxBuffer: HOOK_MAX_BUFFER,
    });
  }
  if (process.platform !== "win32") {
    const biomeBin = path.join(projectDir, "node_modules", ".bin", "biome");
    if (fs.existsSync(biomeBin)) {
      return spawnSync(biomeBin, biomeArgs, {
        cwd: projectDir,
        encoding: "utf8",
        shell: false,
        maxBuffer: HOOK_MAX_BUFFER,
      });
    }
  }
  return null;
}

const input = readStdinJson();

if (typeof input.error === "string" && input.error.length > 0) {
  writeJson({});
  process.exit(0);
}

const projectDir = resolveProjectDir(import.meta.url);
const pkg = readPackageJson(projectDir);
if (!pkg) {
  writeJson({});
  process.exit(0);
}

const rawPath = extractEditedPath(input.toolCall?.args);
const baseDir = typeof input.cwd === "string" ? input.cwd : undefined;
const relPosix = toRepoRelativePosix(projectDir, rawPath, baseDir);
if (!relPosix) {
  writeJson({});
  process.exit(0);
}

const targetPath = path.join(projectDir, ...relPosix.split("/"));
let isFile = false;
try {
  isFile = fs.statSync(targetPath).isFile();
} catch {
  isFile = false;
}

if (!isFile) {
  writeJson({});
  process.exit(0);
}

const hasLintFileScript =
  typeof pkg.scripts?.["lint:file"] === "string" && pkg.scripts["lint:file"].trim() !== "";

const result = hasLintFileScript
  ? runNpm(["run", "--silent", "lint:file", "--", targetPath], projectDir)
  : runBiomeFallback(projectDir, targetPath);

if (!result || result.error?.code === "ENOENT" || result.status === 0) {
  writeJson({});
  process.exit(0);
}

const combined = [result.stdout, result.stderr, result.error?.message].filter(Boolean).join("\n");
const tail = tailLines(combined, 100);
const message = tail
  ? `Edit applied, but lint/format failed for ${relPosix}:\n${tail}`
  : `Edit applied, but lint/format failed for ${relPosix}.`;

writeJson({
  overwriteResult: message,
});
