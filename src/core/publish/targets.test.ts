import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { type Board, BoardSchema } from "../schemas/index.js";
import { publishToGitHubPages, stageActionsArtifact, verifyPublishableBoard } from "./targets.js";

const tempDirs: Array<string> = [];

function tempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "pr-storyboard-publish-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function boardWithoutPullRequest(): Board {
  const { facts, ...board } = boardFor(1, "abc");
  const { pullRequest: _, ...change } = facts.change;
  return { ...board, facts: { ...facts, change } };
}

function boardFor(prNumber: number, headSha: string): Board {
  return {
    schemaVersion: 3,
    generatedAt: "2026-12-20T00:00:00.000Z",
    generation: { mode: "facts-only", generator: "behavvy-cli" },
    degraded: true,
    degradedReason: "No narrative was supplied.",
    facts: {
      schemaVersion: 3,
      change: {
        repo: "Example/App",
        pullRequest: {
          number: prNumber,
          title: "Publish boards",
          body: "",
        },
        baseSha: "aaaa1111",
        headSha,
      },
      files: [],
      verificationFiles: [],
      risks: [],
      coverage: {
        unjudged: [],
        repository: { depth: "head-and-base", sourcesRead: 1, sourcesTotal: 1 },
      },
      stats: {
        totalFiles: 0,
        includedFiles: 0,
        excludedFiles: 0,
        totalAdditions: 0,
        totalDeletions: 0,
        truncated: false,
      },
    },
    narrative: null,
  };
}

describe("publishToGitHubPages", () => {
  it("places the board at pr-<number>/ and returns its Pages URL", async () => {
    const siteDir = tempDir();
    const board = boardFor(83, "bbbb2222");

    const published = await publishToGitHubPages({
      board,
      html: "<!doctype html><p>board</p>",
      siteDir,
      baseUrl: "https://example.github.io/App",
    });

    expect(published.target).toBe("github-pages");
    expect(published.url).toBe("https://example.github.io/App/pr-83/");
    expect(readFileSync(path.join(siteDir, "pr-83", "index.html"), "utf8")).toBe(
      "<!doctype html><p>board</p>",
    );
    expect(
      BoardSchema.parse(
        JSON.parse(readFileSync(path.join(siteDir, "pr-83", "board.json"), "utf8")),
      ),
    ).toEqual(board);
    expect(readdirSync(siteDir).sort()).toEqual([".nojekyll", "pr-83"]);
  });

  it("replaces the board of an older push and leaves other pull requests alone", async () => {
    const siteDir = tempDir();
    const baseUrl = "https://example.github.io/App/";
    await publishToGitHubPages({ board: boardFor(7, "old1"), html: "seven", siteDir, baseUrl });
    await publishToGitHubPages({ board: boardFor(83, "old2"), html: "old", siteDir, baseUrl });
    await publishToGitHubPages({ board: boardFor(83, "new3"), html: "new", siteDir, baseUrl });

    expect(readFileSync(path.join(siteDir, "pr-83", "index.html"), "utf8")).toBe("new");
    expect(readFileSync(path.join(siteDir, "pr-7", "index.html"), "utf8")).toBe("seven");
  });

  it.each(["http://example.github.io/App/", "javascript:alert(1)", "not a url"])(
    "refuses the base URL %s",
    async (baseUrl) => {
      await expect(
        publishToGitHubPages({ board: boardFor(1, "abc"), html: "", siteDir: tempDir(), baseUrl }),
      ).rejects.toThrow(/https URL/);
    },
  );

  it("refuses a board whose commit SHA could escape the directory", async () => {
    await expect(
      publishToGitHubPages({
        board: boardFor(1, "../../etc"),
        html: "",
        siteDir: tempDir(),
        baseUrl: "https://example.github.io/App/",
      }),
    ).rejects.toThrow(/Unsafe commit SHA/);
  });
});

describe("stageActionsArtifact", () => {
  it("lays out index.html and board.json in the artifact directory", async () => {
    const outDir = path.join(tempDir(), "artifact");
    const board = boardFor(83, "bbbb2222");

    const published = await stageActionsArtifact({ board, html: "<p>board</p>", outDir });

    expect(published).toEqual({
      target: "actions-artifact",
      files: [path.join(outDir, "index.html"), path.join(outDir, "board.json")],
    });
    expect(readFileSync(path.join(outDir, "index.html"), "utf8")).toBe("<p>board</p>");
    expect(readdirSync(outDir).sort()).toEqual(["board.json", "index.html"]);
  });
});

describe("verifyPublishableBoard", () => {
  const evidence = [{ path: "src/a.ts" }];
  const narrative = {
    schemaVersion: 2 as const,
    summary: {
      headline: "h",
      why: "w",
      approach: "a",
      what: "w",
      userImpact: { hasImpact: false, description: "d" },
      evidence,
    },
    asIsToBe: [
      {
        topic: "t",
        asIs: "a",
        toBe: "b",
        evidence,
        verification: { status: "uncovered" as const },
      },
    ],
    discrepancies: { unexplainedChanges: [], unimplementedClaims: [] },
    readingGuide: {
      startingPoints: [{ path: "src/a.ts", reason: "r" }],
      fileSummaries: [{ path: "src/a.ts", summary: "s" }],
    },
    risks: [],
  };
  function withNarrative(overrides: { path?: string; truncated?: boolean; degraded?: boolean }) {
    const base = boardFor(1, "abc");
    return {
      ...base,
      generation: { mode: "manual" as const, generator: "claude-code" },
      degraded: overrides.degraded ?? false,
      degradedReason: undefined,
      facts: {
        ...base.facts,
        files: [
          {
            path: "src/a.ts",
            status: "modified" as const,
            additions: 1,
            deletions: 0,
            classification: "included" as const,
            changedLineRanges: [{ start: 1, end: 1 }],
          },
        ],
        stats: { ...base.facts.stats, truncated: overrides.truncated ?? false },
      },
      narrative: {
        ...narrative,
        summary: { ...narrative.summary, evidence: [{ path: overrides.path ?? "src/a.ts" }] },
      },
    };
  }

  it("accepts a facts-only board and a narrative grounded in its facts", () => {
    expect(verifyPublishableBoard(boardFor(1, "abc")).narrative).toBeNull();
    expect(verifyPublishableBoard(withNarrative({})).narrative?.summary.headline).toBe("h");
  });

  it.each([
    ["evidence outside the facts", withNarrative({ path: "src/elsewhere.ts" }), /does not hold/],
    ["a narrative on a truncated PR", withNarrative({ truncated: true }), /must not carry/],
    ["a narrative on a degraded board", withNarrative({ degraded: true }), /must not carry/],
    ["no narrative on a full board", { ...boardFor(1, "abc"), degraded: false }, /degraded/],
    ["an unsafe commit SHA", boardFor(1, "a`b"), /Unsafe commit SHA/],
    ["a change without a pull request", boardWithoutPullRequest(), /without one/],
  ])("refuses %s", (_name, board, message) => {
    expect(() => verifyPublishableBoard(board)).toThrow(message);
  });
});
