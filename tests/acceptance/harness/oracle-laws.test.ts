import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const REPO_ROOT = process.cwd();
const SCRIPT = path.join(REPO_ROOT, "scripts", "oracle-laws.mjs");
const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

type Law = { id: string; statement: string; authority: string; limits: string };

const LAWS: Law[] = [
  { id: "b-law", statement: "For every b, b.", authority: "ADR-B", limits: "Small b." },
  { id: "a-law", statement: "For every a, a.", authority: "ADR-A", limits: "Small a." },
  { id: "c-law", statement: "For every c, c.", authority: "ADR-C", limits: "Small c." },
];

function oracleSource(laws: Law[]): string {
  return [
    `import { oracleProperty } from "@tanstack/oracles";`,
    ...laws.map(
      ({ id, ...law }) =>
        `oracleProperty({ id: ${JSON.stringify(id)}, law: ${JSON.stringify(law)} });`,
    ),
    "",
  ].join("\n");
}

function write(dir: string, file: string, content: string): void {
  mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  writeFileSync(path.join(dir, file), content);
}

// A project with the repository's oracle layout whose oracle files state the given laws.
function project(files: Record<string, string>, lock?: Law[]): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "pr-storyboard-laws-test-"));
  dirs.push(dir);
  symlinkSync(path.join(REPO_ROOT, "node_modules"), path.join(dir, "node_modules"), "junction");
  write(dir, "package.json", `${JSON.stringify({ type: "module" })}\n`);
  write(
    dir,
    "vitest.oracle.config.ts",
    `import { defineConfig } from "vitest/config";\nexport default defineConfig({ test: { include: ["oracles/**/*oracle*.test.ts"] } });\n`,
  );
  for (const [file, content] of Object.entries(files)) write(dir, file, content);
  if (lock !== undefined)
    write(dir, "oracles/laws.lock.json", `${JSON.stringify(lock, null, 2)}\n`);
  return dir;
}

function run(root: string, ...args: string[]): { status: number | null; out: string; err: string } {
  const result = spawnSync(process.execPath, [SCRIPT, "--root", root, ...args], {
    encoding: "utf8",
  });
  return { status: result.status, out: result.stdout, err: result.stderr };
}

const sorted = (laws: Law[]) => [...laws].sort((a, b) => a.id.localeCompare(b.id));

describe("oracle law lock", () => {
  it("passes when every stated law is the approved one, whatever file or order states it", () => {
    const [b, a, c] = LAWS as [Law, Law, Law];
    const root = project(
      {
        "oracles/one.oracle.test.ts": oracleSource([c, a]),
        "oracles/sub/two.oracle.test.ts": oracleSource([b]),
      },
      LAWS,
    );
    const result = run(root);
    expect(result.err).toBe("");
    expect(result.status).toBe(0);
    expect(result.out).toContain("3 laws match");
  });

  it("names every law whose statement, authority, or limits differ from the approved one", () => {
    const [b, a, c] = LAWS as [Law, Law, Law];
    const stated = [
      { ...a, statement: "For every a, anything." },
      { ...b, authority: "Nobody" },
      { ...c, limits: "None." },
    ];
    const root = project({ "oracles/x.oracle.test.ts": oracleSource(stated) }, LAWS);
    const result = run(root);
    expect(result.status).toBe(1);
    expect(result.err).toContain(
      "~ a-law: statement changed\n    approved: For every a, a.\n    stated:   For every a, anything.",
    );
    expect(result.err).toContain("~ b-law: authority changed");
    expect(result.err).toContain("~ c-law: limits changed");
    expect(result.err).toMatch(/^See: docs\/adr\/0017-[a-z0-9-]+\.md$/m);
  });

  it("rejects a law no maintainer approved and an approved law that no oracle states", () => {
    const [b, a] = LAWS as [Law, Law, Law];
    const extra = { id: "d-law", statement: "For every d, d.", authority: "Me", limits: "" };
    const root = project({ "oracles/x.oracle.test.ts": oracleSource([a, b, extra]) }, LAWS);
    const result = run(root);
    expect(result.status).toBe(1);
    expect(result.err).toContain("+ d-law: a new law, not approved yet");
    expect(result.err).toContain("- c-law: an approved law no oracle states any more");
  });

  it("prints the stated laws, by value and sorted by id, in a form that passes once written", () => {
    const source = [
      `import { oracleProperty } from "@tanstack/oracles";`,
      `const AUTHORITY = ["ADR", "B"].join("-");`,
      `oracleProperty({ id: "b-law", law: { statement: "For every b, b.", authority: AUTHORITY, limits: "Small b." } });`,
      `oracleProperty({ id: "a-law", law: ${JSON.stringify({ statement: "For every a, a.", authority: "ADR-A", limits: "Small a." })} });`,
      "",
    ].join("\n");
    const root = project({ "oracles/x.oracle.test.ts": source });
    const printed = run(root, "--print");
    expect(printed.status).toBe(0);
    expect(JSON.parse(printed.out)).toEqual(sorted(LAWS.slice(0, 2)));
    write(root, "oracles/laws.lock.json", printed.out);
    expect(run(root).status).toBe(0);
  });

  it.each([
    [
      "two oracles state the same law id",
      {
        "oracles/x.oracle.test.ts": oracleSource(LAWS),
        "oracles/y.oracle.test.ts": oracleSource(LAWS.slice(0, 1)),
      },
      LAWS,
      /two oracles state law "b-law"/,
    ],
    [
      "an oracle file fails to load",
      { "oracles/x.oracle.test.ts": `${oracleSource(LAWS)}throw new Error("broken");\n` },
      LAWS,
      /cannot read the laws of\n {2}oracles[/\\]x\.oracle\.test\.ts: .*broken/,
    ],
    [
      "an oracle file leaves an unhandled rejection",
      {
        "oracles/x.oracle.test.ts": `${oracleSource(LAWS)}Promise.reject(new Error("lost"));\n`,
      },
      LAWS,
      /cannot read the laws: .*lost/,
    ],
    [
      "an oracle states a law field that is not a string",
      {
        "oracles/x.oracle.test.ts": `${oracleSource(LAWS)}oracleProperty({ id: "d-law", law: { statement: "For every d, d.", authority: "ADR-D" } });\n`,
      },
      LAWS,
      /law "d-law" in oracles[/\\]x\.oracle\.test\.ts must state limits as a string/,
    ],
    [
      "the lock file approves the same law id twice",
      { "oracles/x.oracle.test.ts": oracleSource(LAWS) },
      [...LAWS, { ...(LAWS[0] as Law), statement: "For every b, anything." }],
      /oracles\/laws\.lock\.json approves law "b-law" twice/,
    ],
    [
      "the lock file is missing",
      { "oracles/x.oracle.test.ts": oracleSource(LAWS) },
      undefined,
      /cannot read oracles\/laws\.lock\.json/,
    ],
  ])("fails when %s", (_name, files, lock, message) => {
    const result = run(project(files, lock));
    expect(result.status).toBe(1);
    expect(result.err).toMatch(message);
  });

  it("rejects a lock file whose entries are not all { id, statement, authority, limits } strings", () => {
    const root = project({ "oracles/x.oracle.test.ts": oracleSource(LAWS) });
    write(root, "oracles/laws.lock.json", JSON.stringify([{ id: "a-law", statement: "x" }]));
    const result = run(root);
    expect(result.status).toBe(1);
    expect(result.err).toContain("must be a list of { id, statement, authority, limits } strings");
  });
});
