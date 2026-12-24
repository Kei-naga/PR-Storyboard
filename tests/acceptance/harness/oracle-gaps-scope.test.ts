import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const SCRIPT = path.join(process.cwd(), "scripts", "gaps-affected.mjs");

let repo: string;

function git(...args: string[]): void {
  execFileSync("git", ["-c", "user.name=gaps", "-c", "user.email=gaps@example.com", ...args], {
    cwd: repo,
    stdio: "ignore",
  });
}

function write(file: string, content: string): void {
  mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
  writeFileSync(path.join(repo, file), content);
}

function commitAll(): void {
  git("add", "-A");
  git("commit", "-q", "-m", "change");
}

function run(base = "HEAD^1"): { status: number | null; out: string; err: string } {
  const result = spawnSync(process.execPath, [SCRIPT, base], { cwd: repo, encoding: "utf8" });
  return { status: result.status, out: result.stdout.trim(), err: result.stderr };
}

beforeEach(() => {
  repo = mkdtempSync(path.join(os.tmpdir(), "behavvy-gaps-affected-"));
  git("init", "-q");
  write("oracles/a.oracle.test.ts", 'x({ owns: ["src/owned.ts", "src/part.ts#only"] });\n');
  for (const file of ["src/owned.ts", "src/part.ts", "src/free.ts"]) write(file, "one\n");
  commitAll();
});

afterEach(() => rmSync(repo, { recursive: true, force: true }));

describe("oracle-gaps on a pull request", () => {
  it.each([
    "src/owned.ts",
    "src/part.ts",
    "oracles/model.ts",
    "oracles/mutants/a.json",
    "oracles/日本語.ts",
    "tests/support/world.ts",
    "scripts/run-gaps.mjs",
    "scripts/owned-sources.mjs",
    "vitest.oracle.config.ts",
    "tsconfig.json",
    "package.json",
    "package-lock.json",
    ".github/workflows/oracle-gaps.yml",
  ])("runs when %s changes, whatever else changes with it", (file) => {
    write(file, "two\n");
    write("README.md", "two\n");
    commitAll();
    expect(run()).toMatchObject({ status: 0, out: "affected=true" });
  });

  it.each([
    "src/free.ts",
    "src/owned.ts.md",
    "docs/adr/0001.md",
    "tests/acceptance/a.test.ts",
    "scripts/other.mjs",
  ])("does not run when only %s changes", (file) => {
    write(file, "two\n");
    commitAll();
    expect(run()).toMatchObject({ status: 0, out: "affected=false" });
  });

  it("runs when an owned file is renamed away", () => {
    git("mv", "src/owned.ts", "src/moved.ts");
    commitAll();
    expect(run()).toMatchObject({ status: 0, out: "affected=true" });
  });

  it("fails instead of skipping the check when the base is unknown", () => {
    const result = run("no-such-ref");
    expect(result.status).not.toBe(0);
    expect(result.out).toBe("");
  });

  it("fails instead of skipping the check when an oracle declares no literal owned file", () => {
    write("oracles/b.oracle.test.ts", "x({ owns: OWNED });\n");
    commitAll();
    const result = run();
    expect(result.status).not.toBe(0);
    expect(result.out).toBe("");
    expect(result.err).toContain("b.oracle.test.ts");
  });
});
