import { execFileSync, spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const REPO_ROOT = process.cwd();
const GATE = path.join(REPO_ROOT, ".claude", "hooks", "safety-gate.mjs");
const FAKE_HOME = mkdtempSync(path.join(os.tmpdir(), "pr-storyboard-gate-home-"));
// A push from this checkout also meets the pre-PR review gate, whose answer depends on the branch
// under test; ordinary pushes are checked from a repository on main, which that gate lets through.
const ON_MAIN = mkdtempSync(path.join(os.tmpdir(), "pr-storyboard-gate-main-"));
execFileSync("git", ["init", "-q", "-b", "main"], { cwd: ON_MAIN, stdio: "ignore" });
// A project whose session runs in a git worktree under .claude/worktrees/, as the desktop app does.
const MAIN = mkdtempSync(path.join(os.tmpdir(), "pr-storyboard-gate-project-"));
const WORKTREE = path.join(MAIN, ".claude", "worktrees", "wt");

afterAll(() => {
  rmSync(FAKE_HOME, { recursive: true, force: true });
  rmSync(ON_MAIN, { recursive: true, force: true });
  rmSync(MAIN, { recursive: true, force: true });
});

type HookOutput = {
  hookEventName: string;
  permissionDecision: "deny" | "ask";
  permissionDecisionReason: string;
  additionalContext?: string;
};

function runGate(
  stdin: string,
  projectDir = REPO_ROOT,
): { status: number | null; output: HookOutput | undefined; systemMessage: string | undefined } {
  const result = spawnSync(process.execPath, [GATE], {
    input: stdin,
    encoding: "utf8",
    env: {
      ...process.env,
      CLAUDE_PROJECT_DIR: projectDir,
      HOME: FAKE_HOME,
      USERPROFILE: FAKE_HOME,
      GATE_TEST_TARGET: "biome.json",
      GATE_TEST_PREFIX: "biome",
      GATE_TEST_OUT: path.join(FAKE_HOME, "out"),
      // Shells set `_` to the last command run; `$_` in a command is not that value.
      _: ".",
    },
  });
  const parsed = (result.stdout.trim() === "" ? {} : JSON.parse(result.stdout)) as {
    hookSpecificOutput?: HookOutput;
    systemMessage?: string;
  };
  return {
    status: result.status,
    output: parsed.hookSpecificOutput,
    systemMessage: parsed.systemMessage,
  };
}

function git(cwd: string, ...args: string[]): void {
  execFileSync("git", ["-c", "user.name=gate", "-c", "user.email=gate@example.com", ...args], {
    cwd,
    stdio: "ignore",
  });
}

function decide(
  toolName: string,
  toolInput: Record<string, string>,
  { cwd = REPO_ROOT, projectDir = REPO_ROOT } = {},
): HookOutput | undefined {
  const { status, output } = runGate(
    JSON.stringify({
      hook_event_name: "PreToolUse",
      tool_name: toolName,
      tool_input: toolInput,
      cwd,
    }),
    projectDir,
  );
  expect(status).toBe(0);
  return output;
}

const inRepo = (relative: string) => path.join(REPO_ROOT, relative);
const inWorktree = (relative: string) => path.join(WORKTREE, relative);
// Single-quoted for Bash, so Windows backslashes stay literal.
const OUTSIDE = `'${path.join(FAKE_HOME, "out")}'`;

describe("safety gate (PreToolUse hook)", () => {
  it("is registered for every tool that runs commands or writes files", () => {
    const settings = JSON.parse(readFileSync(inRepo(".claude/settings.json"), "utf8")) as {
      hooks: { PreToolUse: { matcher: string; hooks: { command: string }[] }[] };
    };
    const entry = settings.hooks.PreToolUse.find(({ hooks }) =>
      hooks.some(({ command }) => command.includes(".claude/hooks/safety-gate.mjs")),
    );
    expect(entry).toBeDefined();
    const matcher = new RegExp(`^(?:${entry?.matcher})$`);
    for (const tool of ["Bash", "PowerShell", "Edit", "Write", "NotebookEdit"]) {
      expect(matcher.test(tool), tool).toBe(true);
    }
    expect(matcher.test("Read")).toBe(false);
  });

  describe("blocks commands that skip checks or destroy work", () => {
    it.each([
      ["Bash", "git commit --no-verify -m wip"],
      ["Bash", "git commit -nm wip"],
      ["Bash", "git push --no-verify origin feat/x"],
      ["Bash", "git -c core.hooksPath=/dev/null commit -m wip"],
      ["Bash", "git push --force origin main"],
      ["Bash", "git push -uf origin feat/x"],
      ["Bash", "git push origin +feat/x"],
      ["Bash", "git clean -fdx"],
      ["Bash", "git checkout ."],
      ["Bash", "git checkout main -- ."],
      ["Bash", "git checkout -f ."],
      ["Bash", "git checkout --force ."],
      ["Bash", "sudo -u root git push --force"],
      ["Bash", "env -i git push --force"],
      ["Bash", "FOO=1 sudo --user root env -u HOME git push --force"],
      ["Bash", "git restore ."],
      ["Bash", "rm -rf ."],
      ["Bash", "rm -rf ./*"],
      ["Bash", "rm -r .git"],
      ["Bash", "rm -rf .."],
      ["Bash", "rm -rf ~"],
      ["Bash", "rm -rf /"],
      ["Bash", "npm run lint && git commit --no-verify -m wip"],
      ["Bash", "git commit -F - <<'EOF'\nmessage\nEOF\ngit push --force"],
      ["Bash", `bash -c "git push --force"`],
      ["Bash", "sh -lc 'rm -rf .'"],
      ["Bash", "eval git push --force"],
      ["Bash", `pwsh -Command "Remove-Item -Recurse -Force ."`],
      ["PowerShell", "Remove-Item -Recurse -Force ."],
      ["PowerShell", "git push --force origin main"],
    ])("%s: %s", (tool, command) => {
      const output = decide(tool, { command });
      expect(output?.permissionDecision).toBe("deny");
    });
  });

  describe("blocks writing or deleting credential files", () => {
    it.each([
      ["Edit", { file_path: inRepo(".env") }],
      ["Bash", { command: "rm .env" }],
      ["Write", { file_path: inRepo(".env.local") }],
      ["Write", { file_path: inRepo("certs/server.pem") }],
      ["Write", { file_path: path.join(FAKE_HOME, ".ssh", "id_ed25519") }],
      ["Bash", { command: "echo TOKEN=x >> .env" }],
      ["PowerShell", { command: "Set-Content -Path .env -Value TOKEN=x" }],
    ])("%s: %j", (tool, input) => {
      expect(decide(tool, input)?.permissionDecision).toBe("deny");
    });
  });

  describe("asks before changing files on the settings.json ask list, from any tool", () => {
    it.each([
      ["Edit", { file_path: inRepo("biome.json") }],
      ["Write", { file_path: inRepo("oracles/laws.lock.json") }],
      ["Edit", { file_path: inRepo(".github/workflows/check.yml") }],
      ["Bash", { command: "echo '{}' > biome.json" }],
      ["Bash", { command: "sed -i 's/error/off/' biome.json" }],
      ["Bash", { command: "perl -pi -e 's/a/b/' vitest.config.ts" }],
      ["Bash", { command: "cp /tmp/loose.json biome.json" }],
      ["Bash", { command: "mv oracles/laws.lock.json /tmp/" }],
      ["Bash", { command: "rm -rf oracles" }],
      ["Bash", { command: "rm -rf .github" }],
      ["Bash", { command: "cat x | tee .claude/settings.json" }],
      ["Bash", { command: `bash -c "echo '{}' > biome.json"` }],
      ["PowerShell", { command: "Set-Content -Path biome.json -Value '{}'" }],
      ["PowerShell", { command: "'{}' | Out-File biome.json" }],
    ])("%s: %j", (tool, input) => {
      expect(decide(tool, input)?.permissionDecision).toBe("ask");
    });
  });

  describe("lets ordinary work through without a decision", () => {
    it.each([
      ["Bash", { command: "git commit -m 'mention --no-verify in prose'" }],
      ["Bash", { command: `git -C "${ON_MAIN}" push --force-with-lease origin feat/x` }],
      ["Bash", { command: `git -C "${ON_MAIN}" push -u origin feat/x` }],
      ["Bash", { command: "git reset --soft HEAD~1" }],
      ["Bash", { command: "git clean -n" }],
      ["Bash", { command: "git restore --staged ." }],
      ["Bash", { command: "git checkout -b feat/x" }],
      ["Bash", { command: "git restore src/core/index.ts" }],
      ["Bash", { command: "rm -rf dist coverage" }],
      ["Bash", { command: "rm -rf dist/*" }],
      ["Bash", { command: "rm -rf ~/scratch" }],
      ["Bash", { command: "cp .env.example /tmp/env-template" }],
      ["Bash", { command: "cat biome.json > /tmp/biome-copy.json 2>&1" }],
      ["Bash", { command: "npm run check > /dev/null" }],
      ["Bash", { command: `bash -c "npm run check"` }],
      ["Bash", { command: "git commit -F - <<'EOF'\nrm -rf /\necho x > biome.json\nEOF" }],
      ["PowerShell", { command: "git commit -m @'\nrm -rf /\n'@" }],
      ["PowerShell", { command: "Remove-Item -Recurse -Force dist" }],
      ["Edit", { file_path: inRepo("src/core/index.ts") }],
      ["Edit", { file_path: inRepo("oracles/analyze/analyze-pr.oracle.test.ts") }],
      ["Write", { file_path: inRepo("oracles/mutants/analyze-pr.json") }],
      ["Bash", { command: "mv oracles/analyze/analyze-pr.oracle.test.ts /tmp/" }],
      ["Write", { file_path: inRepo(".env.example") }],
      ["Read", { file_path: inRepo("biome.json") }],
    ])("%s: %j", (tool, input) => {
      expect(decide(tool, input)).toBeUndefined();
    });
  });

  describe("expands the shell variables a command sets or the environment holds", () => {
    it.each([
      ["Bash", `P=.claude/settings.json; echo x > "$P"`],
      ["Bash", `export P=biome.json && echo '{}' > "\${P}"`],
      ["Bash", "D=oracles; rm -rf $D"],
      ["Bash", `echo '{}' > "$GATE_TEST_TARGET"`],
      ["Bash", `bash -c 'P=biome.json; echo x > $P'`],
      ["PowerShell", "$p = 'biome.json'; Set-Content -Path $p -Value '{}'"],
      ["PowerShell", "$P='biome.json'; '{}' | Out-File $p"],
      ["PowerShell", "$env:P = 'biome.json'; '{}' | Out-File $env:P"],
      ["PowerShell", "Set-Content -Path $env:GATE_TEST_TARGET -Value '{}'"],
      ["Bash", `P=biome.json; P=other npm run check; echo x > "$P"`],
      ["Bash", `export FOO P=biome.json; echo x > "$P"`],
      ["Bash", `export P=biome.json FOO; echo x > "$P"`],
      ["Bash", `P=biome; P+=.json; echo x > "$P"`],
      ["PowerShell", "$p= 'biome.json'; Set-Content -Path $p -Value x"],
      ["PowerShell", "$p ='biome.json'; Set-Content -Path $p -Value x"],
      ["PowerShell", "$p = 'biome'; $p += '.json'; Set-Content -Path $p -Value x"],
      [
        "PowerShell",
        "$env:GATE_TEST_PREFIX += '.json'; Set-Content -Path $env:GATE_TEST_PREFIX -Value x",
      ],
      ["Bash", `D=$(echo \\(); echo '{}' > biome.json`],
      ["Bash", "echo $(echo x > biome.json; true)"],
    ])("asks for a protected file named through a variable, %s: %s", (tool, command) => {
      expect(decide(tool, { command })?.permissionDecision).toBe("ask");
    });

    it.each([
      ["Bash", `D=.; rm -rf "$D"`],
      ["Bash", "D=.git; rm -r $D"],
      ["Bash", "G=git; $G push --force"],
      ["PowerShell", "$d = '.'; Remove-Item -Recurse -Force $d"],
      ["Bash", `HOME=/tmp npm run check; rm -rf "$HOME"`],
      ["Bash", `D=.; D=/tmp ls; rm -rf "$D"`],
      ["Bash", `D=$(mktemp -d); D=.; rm -rf "$D"`],
      ["PowerShell", "$x = Remove-Item -Recurse -Force ."],
      ["Bash", "D=$(grep '(' file); rm -rf ."],
      ["Bash", "D=$(grep ')' file); rm -rf ."],
      ["Bash", `MSG=$(sed 's/[^)]*//' f); git push --force`],
      ["Bash", `D="$(echo ")")"; git push --force`],
      ["Bash", "echo $(cat > .env; true)"],
      ["Bash", "echo $(true; git push --force; true)"],
      ["Bash", `echo x > "$(echo '(')/.env"`],
      ["PowerShell", "$x = $(Remove-Item -Recurse -Force .)"],
    ])("blocks a destructive command written through a variable, %s: %s", (tool, command) => {
      expect(decide(tool, { command })?.permissionDecision).toBe("deny");
    });

    it.each([
      ["Bash", `D=${OUTSIDE}; cat > "$D/narrative.json" <<'EOF'\n{}\nEOF`],
      ["Bash", `D=${OUTSIDE} && echo x > "\${D}/biome.json"`],
      ["Bash", `echo x > "$GATE_TEST_OUT/biome.json"`],
      ["Bash", `P=biome.json; echo x > '$P'`],
      ["Bash", `P=biome.json; echo x > \\$P`],
      ["Bash", `P=biome.json npm run check; echo x > "$P"`],
      ["Bash", `D=$(mktemp -d); rm -rf "$D"`],
      ["Bash", `rm -rf "$GATE_TEST_UNSET"`],
      ["Bash", `echo x > "$(git rev-parse --show-toplevel)/notes.tmp"`],
      ["PowerShell", `$d = ${OUTSIDE}; Set-Content -Path "$d\\biome.json" -Value x`],
      ["PowerShell", "$p = 'biome.json'; Set-Content -Path '$p' -Value x"],
      ["PowerShell", "Remove-Item -Recurse -Force $tmp"],
      ["PowerShell", "npm run check > $null"],
      ["Bash", `D=.; D+=/dist; rm -rf "$D"`],
      ["Bash", `D=$(mktemp -d); echo x > "$D/../biome.json"`],
      ["Bash", `rm -rf "$_"`],
      ["Bash", `echo x > "$toString/../biome.json"`],
      ["PowerShell", `Set-Content -Path "$env:constructor/../biome.json" -Value x`],
      ["PowerShell", "$p = 'biome.json'; $p ='notes.tmp'; Set-Content -Path $p -Value x"],
      ["PowerShell", "$p = 'rm'; $p = '.env'"],
    ])("leaves alone a path that is outside, quoted, or unknown, %s: %s", (tool, command) => {
      expect(decide(tool, { command })).toBeUndefined();
    });
  });

  describe("does not judge relative writes after a directory change", () => {
    it.each([
      ["Bash", `d=${OUTSIDE}; mkdir -p "$d" && cd "$d" || exit 1\ncat > package.json <<'E'\n{}\nE`],
      ["Bash", "pushd /tmp; echo x > biome.json"],
      ["Bash", "(cd /tmp && echo x > biome.json && ls)"],
      ["Bash", "{ cd /tmp && echo x > biome.json; }"],
      ["Bash", "cd /tmp && bash -c 'echo x > biome.json'"],
      ["PowerShell", `Set-Location ${OUTSIDE}; Set-Content -Path package.json -Value x`],
    ])("lets it through, %s: %s", (tool, command) => {
      expect(decide(tool, { command })).toBeUndefined();
    });

    it.each([
      ["echo x > biome.json; cd /tmp", "ask"],
      ["cd /tmp && echo x > .env", "deny"],
      ["cd /tmp && git push --force", "deny"],
    ])("still judges the rest of the command: %s", (command, decision) => {
      expect(decide("Bash", { command })?.permissionDecision).toBe(decision);
    });

    it("still asks for a protected file named by its absolute path", () => {
      const target = inRepo("biome.json").replaceAll("\\", "/");
      const command = `cd /tmp && echo x > "${target}"`;
      expect(decide("Bash", { command })?.permissionDecision).toBe("ask");
    });
  });

  describe("judges each write by the checkout that holds it, for a session in a worktree", () => {
    beforeAll(() => {
      mkdirSync(path.join(MAIN, ".claude"));
      copyFileSync(inRepo(".claude/settings.json"), path.join(MAIN, ".claude", "settings.json"));
      git(MAIN, "init", "-q");
      git(MAIN, "add", ".");
      git(MAIN, "commit", "-q", "-m", "init");
      git(MAIN, "worktree", "add", "-q", WORKTREE);
    });

    const inSession = (tool: string, input: Record<string, string>, cwd = WORKTREE) =>
      decide(tool, input, { cwd, projectDir: MAIN })?.permissionDecision;

    it.each([
      ["Bash", { command: "echo x > notes.tmp" }, WORKTREE],
      ["Bash", { command: "cat > tests/new.test.ts <<'EOF'\nx\nEOF" }, WORKTREE],
      ["Bash", { command: "rm -rf dist" }, WORKTREE],
      ["Bash", { command: "echo x > ../notes.tmp" }, inWorktree("src")],
      ["Write", { file_path: inWorktree("src/core/index.ts") }, WORKTREE],
      ["Edit", { file_path: inWorktree("tests/acceptance/x.test.ts") }, WORKTREE],
      ["PowerShell", { command: "Set-Content -Path notes.tmp -Value x" }, WORKTREE],
      ["Edit", { file_path: inWorktree("src/core/index.ts") }, MAIN],
    ])("lets ordinary work in the worktree through, %s: %j", (tool, input, cwd) => {
      expect(inSession(tool, input, cwd)).toBeUndefined();
    });

    it.each([
      ["Edit", { file_path: inWorktree(".claude/settings.json") }, WORKTREE],
      ["Write", { file_path: inWorktree("oracles/laws.lock.json") }, WORKTREE],
      ["Bash", { command: "echo '{}' > biome.json" }, WORKTREE],
      ["Bash", { command: "sed -i 's/a/b/' scripts/x.mjs" }, WORKTREE],
      ["Bash", { command: "echo x > ../biome.json" }, inWorktree("src")],
      ["Edit", { file_path: path.join(MAIN, "biome.json") }, WORKTREE],
      ["Bash", { command: "rm -rf ../other" }, WORKTREE],
      ["Edit", { file_path: inWorktree("biome.json") }, MAIN],
    ])(
      "still asks for the worktree's and the project's protected files, %s: %j",
      (tool, input, cwd) => {
        expect(inSession(tool, input, cwd)).toBe("ask");
      },
    );

    it.each([
      ["Bash", { command: "rm -rf ." }, WORKTREE],
      ["Bash", { command: "rm -r .git" }, WORKTREE],
      ["Bash", { command: "rm -rf .." }, inWorktree("src")],
      ["PowerShell", { command: "Remove-Item -Recurse -Force ." }, WORKTREE],
      ["Bash", { command: `rm -rf "${MAIN.split(path.sep).join("/")}"` }, WORKTREE],
    ])("blocks deleting the worktree or the project, %s: %j", (tool, input, cwd) => {
      expect(inSession(tool, input, cwd)).toBe("deny");
    });
  });

  it("says what was stopped, how to proceed, and which existing decision record applies", () => {
    for (const [tool, input] of [
      ["Bash", { command: "git push --force" }],
      ["Edit", { file_path: inRepo("biome.json") }],
      ["Edit", { file_path: inRepo("oracles/laws.lock.json") }],
    ] as const) {
      const reason = decide(tool, input)?.permissionDecisionReason ?? "";
      const [problem, fix, see] = reason.split("\n");
      expect(problem).toMatch(/^(Blocked|Needs approval): \S/);
      expect(fix).toMatch(/^Fix: \S/);
      expect(see).toMatch(/^See: docs\/adr\/\d{4}-[a-z0-9-]+\.md$/);
      expect(existsSync(inRepo(see?.slice("See: ".length) ?? ""))).toBe(true);
    }
  });

  it("tells the agent, not only the user, why a config change needs approval", () => {
    const output = decide("Edit", { file_path: inRepo("biome.json") });
    expect(output?.permissionDecisionReason).toContain("Fix the code, not the config");
    expect(output?.additionalContext).toBe(output?.permissionDecisionReason);
  });

  it("blocks `git reset --hard` only when it would discard uncommitted changes", () => {
    const repo = mkdtempSync(path.join(os.tmpdir(), "pr-storyboard-gate-repo-"));
    try {
      git(repo, "init", "-q");
      writeFileSync(path.join(repo, "a.txt"), "one\n");
      git(repo, "add", "a.txt");
      git(repo, "commit", "-q", "-m", "init");
      const reset = () =>
        decide("Bash", { command: `git -C "${repo}" reset --hard HEAD` })?.permissionDecision;

      expect(reset()).toBeUndefined();
      writeFileSync(path.join(repo, "untracked.txt"), "kept by reset\n");
      expect(reset()).toBeUndefined();
      writeFileSync(path.join(repo, "a.txt"), "two\n");
      expect(reset()).toBe("deny");
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  it("tells the user when the protected list is unreadable and still blocks what does not depend on it", () => {
    const bareProject = mkdtempSync(path.join(os.tmpdir(), "pr-storyboard-gate-bare-"));
    try {
      const run = (command: string) =>
        runGate(
          JSON.stringify({ tool_name: "Bash", tool_input: { command }, cwd: bareProject }),
          bareProject,
        );
      const protectedWrite = run("echo '{}' > biome.json");
      expect(protectedWrite.status).toBe(0);
      expect(protectedWrite.output).toBeUndefined();
      expect(protectedWrite.systemMessage).toMatch(
        /settings\.json.*protected paths are not enforced/,
      );
      expect(run("git push --force").output?.permissionDecision).toBe("deny");
    } finally {
      rmSync(bareProject, { recursive: true, force: true });
    }
  });

  it.each(["not json", "null", "[]"])(
    "tells the user, without blocking, when it cannot handle the input %s",
    (stdin) => {
      const { status, output, systemMessage } = runGate(stdin);
      expect(status).toBe(0);
      expect(output).toBeUndefined();
      expect(systemMessage).toMatch(/^safety-gate: .*nothing was checked\.$/);
    },
  );
});
