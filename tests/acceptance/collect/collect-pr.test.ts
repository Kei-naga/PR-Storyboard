import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { collectPr, PrDataSchema } from "../../../src/core/index.js";
import { buildPr } from "../../support/builders/index.js";
import { createTestWorld } from "../../support/world.js";

const tempDirs: Array<string> = [];

function createTempOutputDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "pr-storyboard-collect-"));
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

describe("collectPr acceptance flow", () => {
  it("fetches PR metadata, commits, and files via ScmClient and writes <outputBaseDir>/<pr>-<sha>/pr.json", async () => {
    const world = createTestWorld();
    const expectedPr = buildPr()
      .withRepo("example/app")
      .withNumber(123)
      .withTitle("Add collect pipeline")
      .withShas("aaa1111", "bbb2222")
      .withFiles([
        {
          path: "src/core/collect/collect-pr.ts",
          status: "added",
          additions: 45,
          deletions: 0,
          patch: "@@ -0,0 +1,45 @@\n+export async function collectPr() {}\n",
        },
      ])
      .build();

    world.scm.register(expectedPr);
    const outputBaseDir = createTempOutputDir();

    const result = await collectPr({
      scm: world.scm,
      repo: "example/app",
      prNumber: 123,
      outputBaseDir,
    });

    expect(world.scm.requestedPullRequests).toEqual([{ repo: "example/app", prNumber: 123 }]);
    expect(result.outputDir).toBe(path.join(outputBaseDir, "123-bbb2222"));
    expect(result.outputPath).toBe(path.join(outputBaseDir, "123-bbb2222", "pr.json"));
    expect(result.pr).toEqual(expectedPr);

    const diskJson = JSON.parse(readFileSync(result.outputPath, "utf8")) as unknown;
    expect(PrDataSchema.parse(diskJson)).toEqual(expectedPr);
  });

  it("rejects invalid repository slugs, non-positive PR numbers, and unsafe headSha values before writing", async () => {
    const world = createTestWorld();
    const outputBaseDir = createTempOutputDir();

    await expect(
      collectPr({ scm: world.scm, repo: "invalid-slug", prNumber: 1, outputBaseDir }),
    ).rejects.toThrow(RangeError);

    await expect(
      collectPr({ scm: world.scm, repo: "example/app", prNumber: 0, outputBaseDir }),
    ).rejects.toThrow(RangeError);

    const unsafeShaPr = buildPr()
      .withRepo("example/app")
      .withNumber(7)
      .withShas("aaa1111", "../escape")
      .build();
    world.scm.register(unsafeShaPr);

    await expect(
      collectPr({ scm: world.scm, repo: "example/app", prNumber: 7, outputBaseDir }),
    ).rejects.toThrow(RangeError);
  });

  it("rejects mismatched repo or pull request number returned by ScmClient before writing", async () => {
    const outputBaseDir = createTempOutputDir();
    const wrongNumberPr = buildPr().withRepo("example/app").withNumber(999).build();
    const wrongRepoPr = buildPr().withRepo("other/repo").withNumber(42).build();

    await expect(
      collectPr({
        scm: { getPullRequest: async () => wrongNumberPr },
        repo: "example/app",
        prNumber: 42,
        outputBaseDir,
      }),
    ).rejects.toThrow(/mismatch/i);

    await expect(
      collectPr({
        scm: { getPullRequest: async () => wrongRepoPr },
        repo: "example/app",
        prNumber: 42,
        outputBaseDir,
      }),
    ).rejects.toThrow(/mismatch/i);
  });

  it("matches repository slugs case-insensitively in InMemoryScmClient just like GitHub", async () => {
    const world = createTestWorld();
    const pr = buildPr().withRepo("Example/App").withNumber(5).withShas("111", "222").build();
    world.scm.register(pr);
    const outputBaseDir = createTempOutputDir();

    const result = await collectPr({
      scm: world.scm,
      repo: "example/app",
      prNumber: 5,
      outputBaseDir,
    });
    expect(result.pr.repo).toBe("Example/App");
  });
});
