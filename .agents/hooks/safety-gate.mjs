import fs from "node:fs";
import path from "node:path";
import {
  enclosingCheckout,
  extractCommandLine,
  extractEditedPath,
  isAgyExtraProtectedPath,
  readStdinJson,
  resolveCanonicalPath,
  resolveProjectDir,
  runNodeScript,
  toRepoRelativePosix,
  writeJson,
} from "./lib.mjs";

const input = readStdinJson();
const projectDir = resolveProjectDir(import.meta.url);
const rawCwd = typeof input.cwd === "string" && input.cwd.trim() !== "" ? input.cwd : projectDir;
const cwd = resolveCanonicalPath(rawCwd);
const toolName = input.toolCall?.name;
const args = input.toolCall?.args;

let claudePayload = null;
let rawPath = null;
let resolvedTarget = null;

if (toolName === "run_command") {
  const command = extractCommandLine(args);
  if (!command) {
    writeJson({});
    process.exit(0);
  }
  claudePayload = {
    hook_event_name: "PreToolUse",
    tool_name: process.platform === "win32" ? "PowerShell" : "Bash",
    tool_input: { command },
    cwd,
  };
} else {
  rawPath = extractEditedPath(args);
  if (!rawPath) {
    writeJson({});
    process.exit(0);
  }
  resolvedTarget = resolveCanonicalPath(
    path.isAbsolute(rawPath) ? rawPath : path.resolve(cwd, rawPath),
  );
  claudePayload = {
    hook_event_name: "PreToolUse",
    tool_name: "Edit",
    tool_input: { file_path: resolvedTarget },
    cwd,
  };
}

const claudeGate = path.join(projectDir, ".claude", "hooks", "safety-gate.mjs");
if (fs.existsSync(claudeGate)) {
  const result = runNodeScript(claudeGate, projectDir, {
    input: JSON.stringify(claudePayload),
    env: { ...process.env, CLAUDE_PROJECT_DIR: projectDir },
  });

  if (result.status === 0 && typeof result.stdout === "string" && result.stdout.trim() !== "") {
    let parsed;
    try {
      parsed = JSON.parse(result.stdout);
    } catch {
      parsed = null;
    }
    const verdict = parsed?.hookSpecificOutput;
    if (verdict?.permissionDecision === "deny") {
      writeJson({
        decision: "deny",
        reason: verdict.permissionDecisionReason ?? "Blocked by safety gate.",
      });
      process.exit(0);
    }
    if (verdict?.permissionDecision === "ask") {
      writeJson({
        decision: "force_ask",
        reason:
          verdict.permissionDecisionReason ??
          "Editing protected file requires explicit user approval.",
      });
      process.exit(0);
    }
  }
}

if (resolvedTarget !== null) {
  const root = enclosingCheckout(path.dirname(resolvedTarget), projectDir);
  const relPosix = root === null ? null : toRepoRelativePosix(root, resolvedTarget);
  if (relPosix && isAgyExtraProtectedPath(relPosix)) {
    writeJson({
      decision: "force_ask",
      reason: `Needs approval: ${relPosix} sets Antigravity harness configuration.\nFix: Fix the code, not the harness config; edit this file only when the user asked for it.\nSee: docs/adr/0012-agent-harness.md`,
    });
    process.exit(0);
  }
}

writeJson({});
