#!/usr/bin/env bash
# Stop hook: run `npm run check` before allowing Claude Code to finish.
# Exits 2 with failure output on stderr so Claude fixes red checks before stopping.
# Safely no-ops while package.json or its `check` script is not yet defined.

set -euo pipefail

INPUT="$(cat || true)"
PROJECT_DIR="${CLAUDE_PROJECT_DIR:-$(pwd)}"

# Prevent infinite Stop-hook loops when Claude is already continuing from a Stop block.
is_stop_hook_active() {
  if command -v jq >/dev/null 2>&1; then
    printf '%s' "$INPUT" | jq -r 'if .stop_hook_active == true then "true" else "false" end' 2>/dev/null || echo "false"
  elif command -v node >/dev/null 2>&1; then
    printf '%s' "$INPUT" | node -e '
      const fs = require("node:fs");
      try {
        const data = JSON.parse(fs.readFileSync(0, "utf8"));
        process.stdout.write(data?.stop_hook_active === true ? "true" : "false");
      } catch {
        process.stdout.write("false");
      }
    ' 2>/dev/null || echo "false"
  else
    echo "false"
  fi
}

if [[ "$(is_stop_hook_active)" == "true" ]]; then
  exit 0
fi

if [[ ! -f "$PROJECT_DIR/package.json" ]]; then
  exit 0
fi

if ! command -v node >/dev/null 2>&1; then
  exit 0
fi

has_check_script() {
  node -e '
    const fs = require("node:fs");
    try {
      const pkg = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
      const val = pkg?.scripts?.check;
      process.exit(typeof val === "string" && val.trim() !== "" ? 0 : 1);
    } catch {
      process.exit(1);
    }
  ' "$PROJECT_DIR/package.json"
}

if ! has_check_script; then
  exit 0
fi

cd "$PROJECT_DIR"

OUTPUT=""
STATUS=0
OUTPUT="$(npm run check 2>&1)" || STATUS=$?

if [[ "$STATUS" -ne 0 ]]; then
  {
    printf '`npm run check` failed (exit %d). Fix the failures before finishing:\n\n' "$STATUS"
    printf '%s\n' "$OUTPUT" | tail -n 200
  } >&2
  exit 2
fi

exit 0
