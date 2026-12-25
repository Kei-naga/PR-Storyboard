import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runCli } from "../../../src/cli/index.js";
import { BoardSchema, FactsSchema, type Narrative } from "../../../src/core/index.js";
import { buildPr } from "../../support/builders/index.js";
import { createTestWorld } from "../../support/world.js";

const tempDirs: Array<string> = [];

function createTempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "behavvy-cli-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("behavvy analyze settings", () => {
  async function analyze(
    args: ReadonlyArray<string>,
    baseSettings: { config?: string } = {},
    files: Record<string, string> = {},
  ) {
    const cwd = createTempDir();
    const pr = buildPr()
      .withFiles(
        ["src/a.ts", "src/b.ts"].map((name) => ({
          path: name,
          status: "modified",
          additions: 1,
          deletions: 0,
        })),
      )
      .withBaseSettings(baseSettings)
      .build();
    for (const [name, text] of Object.entries({ "pr.json": JSON.stringify(pr), ...files })) {
      writeFileSync(path.join(cwd, name), text);
    }
    const stderr: Array<string> = [];
    const out = path.join(cwd, "facts.json");
    const code = await runCli(["analyze", "pr.json", "--out", out, ...args], {
      cwd,
      stdout: () => {},
      stderr: (line) => stderr.push(line),
    });
    const excluded = existsSync(out)
      ? FactsSchema.parse(JSON.parse(readFileSync(out, "utf8")))
          .files.filter(({ classification }) => classification !== "included")
          .map((file) => file.path)
      : undefined;
    return { code, stderr: stderr.join("\n").trim(), excluded };
  }

  const hide = (name: string) => `noise:\n  extra: ["${name}"]\n`;

  it("takes no settings from the working directory, which may hold another repository", async () => {
    const local = { ".behavvy.yml": hide("src/a.ts"), ".gitattributes": "* linguist-generated\n" };
    expect((await analyze([], {}, local)).excluded).toEqual([]);
    expect((await analyze([], { config: hide("src/b.ts") }, local)).excluded).toEqual(["src/b.ts"]);
  });

  it("uses the files --config and --gitattributes name instead", async () => {
    const files = { "my.yml": hide("src/a.ts"), attributes: "src/b.ts linguist-generated\n" };
    const args = ["--config", "my.yml", "--gitattributes", "attributes"];
    expect((await analyze(args, { config: "language: EN\n" }, files)).excluded).toEqual([
      "src/a.ts",
      "src/b.ts",
    ]);
  });

  it("writes no facts when a config is invalid, and names the file", async () => {
    const problem = 'language: expected "ja" or "en"';
    expect(await analyze([], { config: "language: EN\n" })).toEqual({
      code: 1,
      stderr: `Invalid config .behavvy.yml of example/app at aaaa1111: ${problem}`,
      excluded: undefined,
    });
    expect(await analyze(["--config", "my.yml"], {}, { "my.yml": "language: EN\n" })).toEqual({
      code: 1,
      stderr: `Invalid config my.yml: ${problem}`,
      excluded: undefined,
    });
  });
});

describe("behavvy CLI acceptance flow", () => {
  it("runs collect -> analyze -> validate -> render end to end with injected fakes", async () => {
    const workDir = createTempDir();
    const outDir = path.join(workDir, ".behavvy");
    const world = createTestWorld({ initialTime: "2026-07-02T12:00:00.000Z" });
    const pr = buildPr()
      .withRepo("Example/App")
      .withNumber(12)
      .withTitle("Add cache header")
      .withShas("111aaa", "222bbb")
      .withFiles([
        {
          path: "src/http/cache.ts",
          status: "added",
          additions: 18,
          deletions: 0,
          patch: "@@ -0,0 +1,18 @@\n+export const maxAge = 60;\n",
        },
        {
          path: "src/http/cache.test.ts",
          status: "added",
          additions: 10,
          deletions: 0,
        },
      ])
      .build();
    world.scm.register(pr);

    const run = async (args: ReadonlyArray<string>) => {
      const stdoutLines: Array<string> = [];
      const stderrLines: Array<string> = [];
      const code = await runCli(args, {
        scm: world.scm,
        clock: world.clock,
        cwd: workDir,
        stdout: (line) => stdoutLines.push(line),
        stderr: (line) => stderrLines.push(line),
        detectRepo: () => undefined,
      });
      return { code, stdout: stdoutLines.join("\n"), stderr: stderrLines.join("\n") };
    };

    const helpRes = await run(["--help"]);
    expect(helpRes.code).toBe(0);
    expect(helpRes.stdout).toContain("behavvy collect");
    expect(helpRes.stdout).toContain("--mode");
    expect(helpRes.stdout).toContain("--generator");
    expect(helpRes.stdout).toContain("--model");
    expect(helpRes.stdout).toContain("--config");
    expect(helpRes.stdout).toContain("--gitattributes");

    const unknownRes = await run(["does-not-exist"]);
    expect(unknownRes.code).toBe(1);
    expect(unknownRes.stderr).toContain("Unknown command");

    const expectedArtifactDir = path.join(outDir, "example", "app", "12-222bbb");
    const collectRes = await run([
      "collect",
      "--pr",
      "12",
      "--repo",
      "Example/App",
      "--out",
      outDir,
    ]);
    expect(collectRes.code).toBe(0);
    const collectJson = JSON.parse(collectRes.stdout);
    expect(collectJson.headSha).toBe("222bbb");
    expect(collectJson.outputPath).toBe(path.join(expectedArtifactDir, "pr.json"));

    const analyzeRes = await run(["analyze", collectJson.outputPath]);
    expect(analyzeRes.code).toBe(0);
    const analyzeJson = JSON.parse(analyzeRes.stdout);
    expect(analyzeJson.outputPath).toBe(path.join(expectedArtifactDir, "facts.json"));
    const facts = FactsSchema.parse(JSON.parse(readFileSync(analyzeJson.outputPath, "utf8")));
    expect(facts.change.pullRequest?.number).toBe(12);
    expect(facts.stats.includedFiles).toBe(2);

    const badNarrativePath = path.join(workDir, "bad-narrative.json");
    writeFileSync(badNarrativePath, JSON.stringify({ schemaVersion: 1 }), "utf8");
    const badValidateRes = await run([
      "validate",
      badNarrativePath,
      "--facts",
      analyzeJson.outputPath,
    ]);
    expect(badValidateRes.code).toBe(1);
    expect(JSON.parse(badValidateRes.stderr).ok).toBe(false);

    const validNarrative: Narrative = {
      schemaVersion: 2,
      summary: {
        headline: "Static endpoints can share a 60-second Cache-Control max-age policy.",
        why: "Reduce origin load for static endpoints",
        approach: "Add Cache-Control max-age helper",
        what: "Adds cache module and unit tests",
        userImpact: { hasImpact: false, description: "No visible UI impact" },
        evidence: [{ path: "src/http/cache.ts", startLine: 1, endLine: 10 }],
      },
      asIsToBe: [
        {
          topic: "Static endpoint caching",
          asIs: "Responses did not include a shared Cache-Control max-age constant.",
          toBe: "Exports maxAge = 60 from src/http/cache.ts with unit tests.",
          evidence: [{ path: "src/http/cache.ts", startLine: 1, endLine: 10 }],
          verification: { status: "uncovered" },
        },
      ],
      discrepancies: { unexplainedChanges: [], unimplementedClaims: [] },
      readingGuide: {
        startingPoints: [
          {
            path: "src/http/cache.ts",
            reason: "Defines cache header policy",
            evidence: [{ path: "src/http/cache.ts", startLine: 1, endLine: 10 }],
          },
        ],
        fileSummaries: [
          { path: "src/http/cache.ts", summary: "Exports maxAge cache constant" },
          { path: "src/http/cache.test.ts", summary: "Tests cache header values" },
        ],
      },
      risks: [],
    };
    const goodNarrativePath = path.join(workDir, "narrative.json");
    writeFileSync(goodNarrativePath, JSON.stringify(validNarrative), "utf8");

    const goodValidateRes = await run([
      "validate",
      goodNarrativePath,
      "--facts",
      analyzeJson.outputPath,
    ]);
    expect(goodValidateRes.code).toBe(0);
    expect(JSON.parse(goodValidateRes.stdout)).toEqual({ ok: true });

    const renderRes = await run([
      "render",
      "--facts",
      analyzeJson.outputPath,
      "--narrative",
      goodNarrativePath,
      "--out",
      outDir,
      "--lang",
      "en",
    ]);
    expect(renderRes.code).toBe(0);
    const renderJson = JSON.parse(renderRes.stdout);
    expect(renderJson.degraded).toBe(false);
    expect(renderJson.boardPath).toBe(path.join(expectedArtifactDir, "board.json"));
    expect(renderJson.htmlPath).toBe(path.join(expectedArtifactDir, "board.html"));
    expect(path.dirname(collectJson.outputPath)).toBe(path.dirname(analyzeJson.outputPath));
    expect(path.dirname(collectJson.outputPath)).toBe(path.dirname(renderJson.boardPath));
    expect(path.dirname(collectJson.outputPath)).toBe(path.dirname(renderJson.htmlPath));

    const savedBoard = BoardSchema.parse(JSON.parse(readFileSync(renderJson.boardPath, "utf8")));
    expect(savedBoard.generatedAt).toBe("2026-07-02T12:00:00.000Z");
    expect(savedBoard.narrative).toEqual(validNarrative);
    const savedHtml = readFileSync(renderJson.htmlPath, "utf8");
    expect(savedHtml).toContain("<!DOCTYPE html>");
    expect(savedHtml).toContain("Reduce origin load");
    expect(savedHtml).toContain("Static endpoint caching");
    expect(savedHtml).toContain("Before (As-Is)");
    expect(savedHtml).toContain("After (To-Be)");

    const degradedOutDir = path.join(workDir, ".behavvy-degraded");
    const degradedRes = await run([
      "render",
      "--facts",
      analyzeJson.outputPath,
      "--generator",
      "   ",
      "--model",
      "  ",
      "--out",
      degradedOutDir,
    ]);
    expect(degradedRes.code).toBe(0);
    const degradedJson = JSON.parse(degradedRes.stdout);
    expect(degradedJson.degraded).toBe(true);
    const degradedBoard = BoardSchema.parse(
      JSON.parse(readFileSync(degradedJson.boardPath, "utf8")),
    );
    expect(degradedBoard.generation).toEqual({
      mode: "facts-only",
      generator: "behavvy-cli",
    });

    const conflictingModeRes = await run([
      "render",
      "--facts",
      analyzeJson.outputPath,
      "--narrative",
      goodNarrativePath,
      "--mode",
      "facts-only",
      "--out",
      degradedOutDir,
    ]);
    expect(conflictingModeRes.code).toBe(1);
    expect(conflictingModeRes.stderr).toContain("--mode facts-only");
  });
});
