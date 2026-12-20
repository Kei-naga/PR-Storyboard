#!/usr/bin/env node
// After `gh pr create`, asks the agent to write the new PR's board with the context it already
// has, then publish it (ADR-0023). Silent when there is nothing to do.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

const PR_CREATE = /\bgh\s+pr\s+create\b/;
const PR_URL = /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/pull\/\d+$/;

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
  const args = ["pr", "view", "--json", "number,url,state,headRefOid"];
  try {
    const out = execFileSync(fake ? process.execPath : "gh", fake ? [fake, ...args] : args, {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 10_000,
    });
    const pr = JSON.parse(out);
    return pr.state === "OPEN" && PR_URL.test(pr.url) && /^[0-9a-f]+$/i.test(pr.headRefOid)
      ? pr
      : null;
  } catch {
    return null;
  }
}

const input = readInput();
const command = input?.tool_input?.command;
if (typeof command !== "string" || !PR_CREATE.test(command)) process.exit(0);
// The session's cwd, not CLAUDE_PROJECT_DIR: in a worktree session the PR belongs to the
// worktree's branch, and its boards are saved under the worktree.
const workDir = input.cwd ?? process.env.CLAUDE_PROJECT_DIR ?? process.cwd();
const pr = openPullRequest(workDir);
if (pr === null) process.exit(0);

// Boards are saved under the repository that hosts the PR, lowercased (resolveArtifactDir).
const [, owner = "", name = ""] = PR_URL.exec(pr.url) ?? [];
const boardDir = path.join(
  workDir,
  ".storyboard",
  owner.toLowerCase(),
  name.toLowerCase(),
  `${pr.number}-${pr.headRefOid}`,
);
if (existsSync(path.join(boardDir, "board.json"))) process.exit(0);

const context = [
  `PR #${pr.number} (${pr.url}) was just opened at ${pr.headRefOid}.`,
  "Before you report back, write and publish its PR-Storyboard board with what you know of this work:",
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
