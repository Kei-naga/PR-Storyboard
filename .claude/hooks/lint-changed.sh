#!/usr/bin/env bash

set -euo pipefail

INPUT="$(cat || true)"
PROJECT_DIR="${CLAUDE_PROJECT_DIR:-$(pwd)}"

# Do not fail when package.json is absent so docs-only work is not blocked before Phase 1 scaffolding.
if [[ ! -f "$PROJECT_DIR/package.json" ]]; then
  exit 0
fi

extract_file_path() {
  if command -v jq >/dev/null 2>&1; then
    printf '%s' "$INPUT" | jq -r '.tool_input.file_path // empty' 2>/dev/null || true
  elif command -v node >/dev/null 2>&1; then
    printf '%s' "$INPUT" | node -e '
      const fs = require("node:fs");
      try {
        const data = JSON.parse(fs.readFileSync(0, "utf8"));
        const p = data?.tool_input?.file_path;
        if (typeof p === "string") process.stdout.write(p);
      } catch {}
    ' 2>/dev/null || true
  fi
}

FILE_PATH="$(extract_file_path)"
if [[ -z "$FILE_PATH" ]]; then
  exit 0
fi

if [[ "$FILE_PATH" != /* ]]; then
  FILE_PATH="$PROJECT_DIR/$FILE_PATH"
fi

if [[ ! -f "$FILE_PATH" ]]; then
  exit 0
fi

# Resolve symlinks instead of doing a raw string prefix check so links pointing outside the repo are not modified.
if command -v node >/dev/null 2>&1; then
  IN_PROJECT="$(node -e '
    const fs = require("node:fs");
    const path = require("node:path");
    try {
      const root = fs.realpathSync(process.argv[1]);
      const target = fs.realpathSync(process.argv[2]);
      const rel = path.relative(root, target);
      const inside = rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
      process.stdout.write(inside ? "true" : "false");
    } catch {
      process.stdout.write("false");
    }
  ' "$PROJECT_DIR" "$FILE_PATH")"
  if [[ "$IN_PROJECT" != "true" ]]; then
    exit 0
  fi
else
  exit 0
fi

has_npm_script() {
  local script_name="$1"
  node -e '
    const fs = require("node:fs");
    try {
      const pkg = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
      const val = pkg?.scripts?.[process.argv[2]];
      process.exit(typeof val === "string" && val.trim() !== "" ? 0 : 1);
    } catch {
      process.exit(1);
    }
  ' "$PROJECT_DIR/package.json" "$script_name"
}

cd "$PROJECT_DIR"

OUTPUT=""
STATUS=0

if command -v npm >/dev/null 2>&1 && has_npm_script "lint:file"; then
  OUTPUT="$(npm run --silent lint:file -- "$FILE_PATH" 2>&1)" || STATUS=$?
elif [[ -x "$PROJECT_DIR/node_modules/.bin/biome" ]]; then
  OUTPUT="$("$PROJECT_DIR/node_modules/.bin/biome" check --write --files-ignore-unknown=true --no-errors-on-unmatched "$FILE_PATH" 2>&1)" || STATUS=$?
else
  if [[ -x "$PROJECT_DIR/node_modules/.bin/prettier" ]]; then
    PRETTIER_OUT="$("$PROJECT_DIR/node_modules/.bin/prettier" --write --ignore-unknown "$FILE_PATH" 2>&1)" || {
      STATUS=$?
      OUTPUT+="$PRETTIER_OUT"$'\n'
    }
  fi

  case "$FILE_PATH" in
    *.js|*.jsx|*.mjs|*.cjs|*.ts|*.tsx|*.mts|*.cts)
      if [[ -x "$PROJECT_DIR/node_modules/.bin/eslint" ]]; then
        ESLINT_OUT="$("$PROJECT_DIR/node_modules/.bin/eslint" --fix "$FILE_PATH" 2>&1)" || {
          STATUS=$?
          OUTPUT+="$ESLINT_OUT"$'\n'
        }
      fi
      ;;
  esac
fi

if [[ "$STATUS" -ne 0 ]]; then
  {
    printf 'Lint/format failed for %s:\n' "$FILE_PATH"
    printf '%s\n' "$OUTPUT" | tail -n 100
  } >&2
  exit 2
fi

exit 0
