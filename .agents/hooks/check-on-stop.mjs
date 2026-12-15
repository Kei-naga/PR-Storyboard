import {
  readPackageJson,
  readStdinJson,
  resolveProjectDir,
  runNpm,
  tailLines,
  writeJson,
} from "./lib.mjs";

const input = readStdinJson();

const shouldSkip =
  input.continuationActive === true ||
  input.fullyIdle === false ||
  (typeof input.terminationReason === "string" &&
    input.terminationReason !== "" &&
    input.terminationReason !== "NO_TOOL_CALL");

if (shouldSkip) {
  writeJson({ decision: "stop" });
  process.exit(0);
}

const projectDir = resolveProjectDir(import.meta.url);
const pkg = readPackageJson(projectDir);
if (!pkg || typeof pkg.scripts?.check !== "string" || pkg.scripts.check.trim() === "") {
  writeJson({ decision: "stop" });
  process.exit(0);
}

const result = runNpm(["run", "check"], projectDir);
if (result.error?.code === "ENOENT" || result.status === 0) {
  writeJson({ decision: "stop" });
  process.exit(0);
}

const combined = [result.stdout, result.stderr, result.error?.message].filter(Boolean).join("\n");
const tail = tailLines(combined, 200);
const exitCode = typeof result.status === "number" ? result.status : 1;

writeJson({
  decision: "continue",
  reason: `\`npm run check\` failed (exit ${exitCode}). Fix the failures before finishing:\n\n${tail}`,
});
