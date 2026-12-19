#!/usr/bin/env node
// After a push or `gh pr create`, asks the agent to write this PR's board with the context it
// already has, then publish it (ADR-0023). Silent when there is nothing to do.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

// git's global options may sit before the subcommand, e.g. "git -C repo push".
const PUSH_OR_CREATE =
  /\bgit(?:\s+(?:-[Cc]\s+\S+|--?[\w-]+(?:=\S+)?))*\s+push\b|\bgh\s+pr\s+create\b/;

function readInput() {
  try {
    return JSON.parse(readFileSync(0, "utf8"));
  } catch {
    return null;
  }
}

function openPullRequest(cwd) {
  // PR_STORYBOARD_GH points at a stand-in for `gh` in tests.
  const fake = process.env.PR_STORYBOARD_GH;
  const args = [
    "pr",
    "view",
    "--json",
    "number,url,state,headRefOid,headRepositoryOwner,headRepository",
  ];
  try {
    const out = execFileSync(fake ? process.execPath : "gh", fake ? [fake, ...args] : args, {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 10_000,
    });
    const pr = JSON.parse(out);
    return pr.state === "OPEN" ? pr : null;
  } catch {
    return null;
  }
}

const input = readInput();
const command = input?.tool_input?.command;
if (typeof command !== "string" || !PUSH_OR_CREATE.test(command) || command.includes("gh-pages")) {
  process.exit(0);
}
const projectDir = process.env.CLAUDE_PROJECT_DIR ?? input.cwd ?? process.cwd();
const pr = openPullRequest(projectDir);
if (pr === null) process.exit(0);

const owner = String(pr.headRepositoryOwner?.login ?? "").toLowerCase();
const name = String(pr.headRepository?.name ?? "").toLowerCase();
const boardDir = path.join(projectDir, ".storyboard", owner, name, `${pr.number}-${pr.headRefOid}`);
if (existsSync(path.join(boardDir, "board.json"))) process.exit(0);

const context = [
  `PR #${pr.number} (${pr.url}) is now at ${pr.headRefOid}, and it has no PR-Storyboard board yet.`,
  "Before you report back, write and publish its board with what you know of this work:",
  `1. Follow the \`storyboard\` prompt of the \`pr-storyboard\` MCP server for pr=${pr.number}: get_pr_facts, get_board_schema, then render_board with your model name.`,
  "2. Publish the saved board: `node dist/cli/bin.js publish --board <boardPath> --target github-pages --push`.",
  "3. Point the PR at it: `node dist/cli/bin.js comment --board <boardPath> --board-url <url printed by publish>`.",
  "If the user said not to, or the MCP server is not available, say so instead.",
].join("\n");

process.stdout.write(
  `${JSON.stringify({
    hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: context },
  })}\n`,
);
