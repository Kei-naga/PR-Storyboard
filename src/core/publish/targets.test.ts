import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { type Board, BoardSchema } from "../schemas/index.js";
import { publishToGitHubPages, stageActionsArtifact } from "./targets.js";

const tempDirs: Array<string> = [];

function tempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "pr-storyboard-publish-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function boardFor(prNumber: number, headSha: string): Board {
  return {
    schemaVersion: 2,
    generatedAt: "2026-12-20T00:00:00.000Z",
    generation: { mode: "facts-only", generator: "pr-storyboard-cli" },
    degraded: true,
    degradedReason: "No narrative was supplied.",
    facts: {
      schemaVersion: 2,
      pr: {
        repo: "Example/App",
        number: prNumber,
        title: "Publish boards",
        body: "",
        baseSha: "aaaa1111",
        headSha,
      },
      files: [],
      verificationFiles: [],
      risks: [],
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
