import {
  extractEditedPath,
  isProtectedPath,
  readStdinJson,
  resolveProjectDir,
  toRepoRelativePosix,
  writeJson,
} from "./lib.mjs";

const input = readStdinJson();
const projectDir = resolveProjectDir(import.meta.url);
const rawPath = extractEditedPath(input.toolCall?.args);
const baseDir = typeof input.cwd === "string" ? input.cwd : undefined;
const relPosix = toRepoRelativePosix(projectDir, rawPath, baseDir);

if (relPosix && isProtectedPath(relPosix)) {
  writeJson({
    decision: "force_ask",
    reason: `Editing protected file "${relPosix}" requires explicit user approval (harness/oracle/config guard).`,
  });
} else {
  writeJson({});
}
