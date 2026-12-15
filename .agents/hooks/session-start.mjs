import fs from "node:fs";
import path from "node:path";
import { resolveProjectDir, runNodeScript, writeJson } from "./lib.mjs";

const projectDir = resolveProjectDir(import.meta.url);
const claudeHook = path.join(projectDir, ".claude", "hooks", "session-start.mjs");

if (!fs.existsSync(claudeHook)) {
  writeJson({});
  process.exit(0);
}

const result = runNodeScript(claudeHook, projectDir, {
  env: { ...process.env, CLAUDE_PROJECT_DIR: projectDir },
});

if (result.status !== 0 || typeof result.stdout !== "string" || result.stdout.trim() === "") {
  writeJson({});
  process.exit(0);
}

let parsed;
try {
  parsed = JSON.parse(result.stdout);
} catch {
  writeJson({});
  process.exit(0);
}

const context = parsed?.hookSpecificOutput?.additionalContext;
if (typeof context === "string" && context.trim() !== "") {
  writeJson({
    injectSteps: [
      {
        systemMessage: {
          systemMessage: context,
        },
      },
    ],
  });
} else {
  writeJson({});
}
