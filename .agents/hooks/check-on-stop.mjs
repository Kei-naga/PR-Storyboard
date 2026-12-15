import fs from "node:fs";
import path from "node:path";
import {
  readPackageJson,
  readStdinJson,
  resolveProjectDir,
  runNodeScript,
  runNpm,
  tailLines,
  writeJson,
} from "./lib.mjs";

const input = readStdinJson();

const shouldRun =
  input.continuationActive !== true &&
  input.fullyIdle === true &&
  input.terminationReason === "NO_TOOL_CALL";

if (!shouldRun) {
  writeJson({ decision: "stop" });
  process.exit(0);
}

const projectDir = resolveProjectDir(import.meta.url);
const reasons = [];

const pkg = readPackageJson(projectDir);
if (pkg && typeof pkg.scripts?.check === "string" && pkg.scripts.check.trim() !== "") {
  const result = runNpm(["run", "check"], projectDir);
  if (result.error?.code !== "ENOENT" && result.status !== 0) {
    const combined = [result.stdout, result.stderr, result.error?.message]
      .filter(Boolean)
      .join("\n");
    const tail = tailLines(combined, 200);
    const exitCode = typeof result.status === "number" ? result.status : 1;
    reasons.push(
      `\`npm run check\` failed (exit ${exitCode}). Fix the failures before finishing:\n\n${tail}`,
    );
  }
}

const adrHook = path.join(projectDir, ".claude", "hooks", "adr-on-stop.mjs");
if (fs.existsSync(adrHook)) {
  const adr = runNodeScript(adrHook, projectDir, {
    input: "{}",
    env: { ...process.env, CLAUDE_PROJECT_DIR: projectDir },
  });
  if (adr.status === 2 && typeof adr.stderr === "string" && adr.stderr.trim() !== "") {
    reasons.push(adr.stderr.trim());
  }
}

writeJson(
  reasons.length === 0
    ? { decision: "stop" }
    : { decision: "continue", reason: reasons.join("\n\n") },
);
