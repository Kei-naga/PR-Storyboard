import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const REPO_ROOT = process.cwd();
const AGENTS_DIR = path.join(REPO_ROOT, ".agents");

function runAgyHook(
  scriptName: string,
  payload: unknown,
  agentsDir = AGENTS_DIR,
): Record<string, unknown> {
  const result = spawnSync(process.execPath, [`./hooks/${scriptName}`], {
    cwd: agentsDir,
    input: JSON.stringify(payload),
    encoding: "utf8",
  });
  expect(result.status).toBe(0);
  expect(result.stdout.trim()).not.toBe("");
  return JSON.parse(result.stdout) as Record<string, unknown>;
}

describe("Antigravity hooks (.agents/hooks.json)", () => {
  it("registers flat SessionStart/Stop and grouped PreToolUse/PostToolUse handlers", () => {
    const config = JSON.parse(readFileSync(path.join(AGENTS_DIR, "hooks.json"), "utf8")) as Record<
      string,
      Record<string, unknown[]>
    >;

    const sessionHandlers = config["session-start"]?.SessionStart as { command: string }[];
    expect(Array.isArray(sessionHandlers)).toBe(true);
    expect(sessionHandlers.some((h) => h.command === "node ./hooks/session-start.mjs")).toBe(true);

    const stopHandlers = config["check-on-stop"]?.Stop as { command: string }[];
    expect(Array.isArray(stopHandlers)).toBe(true);
    expect(stopHandlers.some((h) => h.command === "node ./hooks/check-on-stop.mjs")).toBe(true);

    const preGroups = config["safety-gate"]?.PreToolUse as {
      matcher: string;
      hooks: { command: string }[];
    }[];
    const preEntry = preGroups.find((g) =>
      g.hooks.some((h) => h.command === "node ./hooks/safety-gate.mjs"),
    );
    expect(preEntry).toBeDefined();
    const preMatcher = new RegExp(`^(?:${preEntry?.matcher})$`);
    for (const tool of [
      "run_command",
      "edit_file",
      "write_file",
      "write_to_file",
      "replace_file_content",
      "multi_replace_file_content",
    ]) {
      expect(preMatcher.test(tool), tool).toBe(true);
    }

    const postGroups = config["lint-changed"]?.PostToolUse as {
      matcher: string;
      hooks: { command: string }[];
    }[];
    const postEntry = postGroups.find((g) =>
      g.hooks.some((h) => h.command === "node ./hooks/lint-changed.mjs"),
    );
    expect(postEntry).toBeDefined();
    const postMatcher = new RegExp(`^(?:${postEntry?.matcher})$`);
    for (const tool of [
      "edit_file",
      "write_file",
      "write_to_file",
      "replace_file_content",
      "multi_replace_file_content",
    ]) {
      expect(postMatcher.test(tool), tool).toBe(true);
    }
    expect(postMatcher.test("run_command")).toBe(false);
  });

  it("session-start.mjs injects dependency and branch state as a systemMessage step", () => {
    const output = runAgyHook("session-start.mjs", { hookEventName: "SessionStart" });
    const steps = output.injectSteps as { systemMessage?: { systemMessage?: string } }[];
    expect(Array.isArray(steps)).toBe(true);
    const message = steps[0]?.systemMessage?.systemMessage ?? "";
    expect(message).toContain("Session start state:");
    expect(message).toContain("Dependencies:");
    expect(message).toContain("Branch:");
  });

  describe("safety-gate.mjs (PreToolUse)", () => {
    it.each([
      "git push --force origin main",
      "git commit --no-verify -m wip",
      "rm -rf .",
      'pwsh -Command "Remove-Item -Recurse -Force ."',
    ])("denies dangerous command: %s", (command) => {
      const output = runAgyHook("safety-gate.mjs", {
        toolCall: { name: "run_command", args: { CommandLine: command } },
        cwd: REPO_ROOT,
      });
      expect(output.decision).toBe("deny");
      expect(typeof output.reason).toBe("string");
    });

    it("allows benign commands", () => {
      const output = runAgyHook("safety-gate.mjs", {
        toolCall: { name: "run_command", args: { CommandLine: "git status" } },
        cwd: REPO_ROOT,
      });
      expect(output).toEqual({});
    });

    it("denies credential file edits", () => {
      const output = runAgyHook("safety-gate.mjs", {
        toolCall: { name: "write_file", args: { Path: path.join(REPO_ROOT, ".env") } },
        cwd: REPO_ROOT,
      });
      expect(output.decision).toBe("deny");
    });

    it.each([
      "oracles/laws.lock.json",
      "AGENTS.md",
      "package.json",
      "tsconfig.json",
      ".gitignore",
      ".github/workflows/check.yml",
      ".agents/hooks.json",
      "GEMINI.md",
      ".agent/hooks.json",
    ])("requires force_ask for protected file: %s", (relPath) => {
      const output = runAgyHook("safety-gate.mjs", {
        toolCall: { name: "edit_file", args: { Path: relPath } },
        cwd: REPO_ROOT,
      });
      expect(output.decision).toBe("force_ask");
      expect(typeof output.reason).toBe("string");
    });

    it.each([
      "src/cli/run-cli.ts",
      "oracles/new/foo.oracle.test.ts",
      path.join(os.tmpdir(), "antigravity-outside-repo-test.ts"),
    ])("allows regular source and outside-repo files: %s", (targetPath) => {
      const output = runAgyHook("safety-gate.mjs", {
        toolCall: { name: "edit_file", args: { Path: targetPath } },
        cwd: REPO_ROOT,
      });
      expect(output).toEqual({});
    });

    describe("in a session that runs in a git worktree under the project", () => {
      const main = mkdtempSync(path.join(os.tmpdir(), "pr-storyboard-agy-main-"));
      const worktree = path.join(main, ".claude", "worktrees", "wt");
      const git = (...args: string[]) =>
        execFileSync(
          "git",
          ["-c", "user.name=gate", "-c", "user.email=gate@example.com", ...args],
          {
            cwd: main,
            stdio: "ignore",
          },
        );

      beforeAll(() => {
        for (const file of [
          ".claude/settings.json",
          ".claude/hooks/safety-gate.mjs",
          "scripts/agy-review-state.mjs",
          ".agents/hooks/safety-gate.mjs",
          ".agents/hooks/lib.mjs",
        ]) {
          mkdirSync(path.dirname(path.join(main, file)), { recursive: true });
          copyFileSync(path.join(REPO_ROOT, file), path.join(main, file));
        }
        git("init", "-q");
        git("add", ".");
        git("commit", "-q", "-m", "init");
        git("worktree", "add", "-q", worktree);
      });

      afterAll(() => {
        rmSync(main, { recursive: true, force: true });
      });

      const run = (name: string, args: Record<string, string>) =>
        runAgyHook(
          "safety-gate.mjs",
          { toolCall: { name, args }, cwd: worktree },
          path.join(main, ".agents"),
        );

      it.each([
        ["edit_file", { Path: "notes.tmp" }],
        ["write_file", { Path: path.join(worktree, "src", "a.ts") }],
        ["run_command", { CommandLine: "echo x > notes.tmp" }],
      ])("allows ordinary work in the worktree: %s %j", (name, args) => {
        expect(run(name, args)).toEqual({});
      });

      it.each([
        ["edit_file", { Path: ".agent/hooks.json" }],
        ["edit_file", { Path: "GEMINI.md" }],
        ["edit_file", { Path: ".agents/hooks.json" }],
        ["edit_file", { Path: "biome.json" }],
      ])("requires force_ask for the worktree's protected files: %s %j", (name, args) => {
        expect(run(name, args).decision).toBe("force_ask");
      });

      it("denies deleting the worktree", () => {
        expect(run("run_command", { CommandLine: "rm -rf ." }).decision).toBe("deny");
      });
    });
  });

  describe("lint-changed.mjs (PostToolUse)", () => {
    it("returns {} for a clean file, on tool error, and for outside-repo files", () => {
      expect(
        runAgyHook("lint-changed.mjs", {
          toolCall: { name: "edit_file", args: { Path: "src/cli/run-cli.ts" } },
          cwd: REPO_ROOT,
        }),
      ).toEqual({});

      expect(
        runAgyHook("lint-changed.mjs", {
          error: "tool failed",
          toolCall: { name: "edit_file", args: { Path: "src/cli/run-cli.ts" } },
          cwd: REPO_ROOT,
        }),
      ).toEqual({});

      expect(
        runAgyHook("lint-changed.mjs", {
          toolCall: {
            name: "edit_file",
            args: { Path: path.join(os.tmpdir(), "antigravity-outside-lint-test.ts") },
          },
          cwd: REPO_ROOT,
        }),
      ).toEqual({});
    });

    it("returns overwriteResult when Biome reports an error in an edited file", () => {
      const tmpFile = path.join(
        REPO_ROOT,
        "tests",
        "acceptance",
        "harness",
        `.tmp-agy-lint-${process.pid}.ts`,
      );
      try {
        writeFileSync(tmpFile, "debugger;\n", "utf8");
        const output = runAgyHook("lint-changed.mjs", {
          toolCall: { name: "write_file", args: { Path: tmpFile } },
          cwd: REPO_ROOT,
        });
        expect(typeof output.overwriteResult).toBe("string");
        expect(output.overwriteResult).toContain("lint/format failed");
      } finally {
        rmSync(tmpFile, { force: true });
      }
    });
  });

  describe("check-on-stop.mjs (Stop)", () => {
    it.each([
      { continuationActive: true, fullyIdle: true, terminationReason: "NO_TOOL_CALL" },
      { continuationActive: false, fullyIdle: false, terminationReason: "NO_TOOL_CALL" },
      { continuationActive: false, fullyIdle: true, terminationReason: "USER_CANCELED" },
      { terminationReason: "NO_TOOL_CALL" },
      { fullyIdle: true },
      {},
    ])("returns decision=stop when skipped (%j)", (payload) => {
      expect(runAgyHook("check-on-stop.mjs", payload)).toEqual({ decision: "stop" });
    });
  });
});
