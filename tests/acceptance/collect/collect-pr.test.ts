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
  it("fetches PR metadata, commits, and files via ScmClient and writes <outputBaseDir>/<owner>/<name>/<pr>-<sha>/pr.json", async () => {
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
    expect(result.outputDir).toBe(path.join(outputBaseDir, "example", "app", "aaa1111..bbb2222"));
    expect(result.outputPath).toBe(
      path.join(outputBaseDir, "example", "app", "aaa1111..bbb2222", "pr.json"),
    );
    expect(result.pr).toEqual(expectedPr);

    const diskJson = JSON.parse(readFileSync(result.outputPath, "utf8")) as unknown;
    expect(PrDataSchema.parse(diskJson)).toEqual(expectedPr);
  });

  it("rejects invalid or path-traversal repository slugs, non-positive PR numbers, and unsafe headSha values before writing", async () => {
    const world = createTestWorld();
    const outputBaseDir = createTempOutputDir();

    for (const badRepo of ["invalid-slug", "../repo", "owner/..", "owner/.", "a/b/c"]) {
      await expect(
        collectPr({ scm: world.scm, repo: badRepo, prNumber: 1, outputBaseDir }),
      ).rejects.toThrow(RangeError);
    }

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
    ).rejects.toThrow(
      new RangeError('Unsafe commit SHA "../escape" cannot be used in storage keys or paths.'),
    );

    // Guard against Unicode case-folding mismatch (e.g. U+212A Kelvin sign lowercasing to "k")
    const nonAsciiRepoPr = buildPr().withRepo("\u212Ae/app").withNumber(8).build();
    await expect(
      collectPr({
        scm: { getPullRequest: async () => nonAsciiRepoPr },
        repo: "ke/app",
        prNumber: 8,
        outputBaseDir,
      }),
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

  it("normalizes mixed-case repository slugs to lowercase paths matching LocalFileBoardStore", async () => {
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
    expect(result.outputDir).toBe(path.join(outputBaseDir, "example", "app", "111..222"));
    expect(result.outputPath).toBe(
      path.join(outputBaseDir, "example", "app", "111..222", "pr.json"),
    );
  });

  it("isolates collected PRs from different repositories sharing the same PR number and SHA", async () => {
    const world = createTestWorld();
    const prA = buildPr()
      .withRepo("org-a/service")
      .withNumber(10)
      .withTitle("Service A change")
      .withShas("aaa1111", "sharedsha")
      .build();
    const prB = buildPr()
      .withRepo("org-b/service")
      .withNumber(10)
      .withTitle("Service B change")
      .withShas("aaa1111", "sharedsha")
      .build();
    world.scm.register(prA);
    world.scm.register(prB);
    const outputBaseDir = createTempOutputDir();

    const resA = await collectPr({
      scm: world.scm,
      repo: "org-a/service",
      prNumber: 10,
      outputBaseDir,
    });
    const resB = await collectPr({
      scm: world.scm,
      repo: "org-b/service",
      prNumber: 10,
      outputBaseDir,
    });

    expect(resA.outputDir).toBe(path.join(outputBaseDir, "org-a", "service", "aaa1111..sharedsha"));
    expect(resB.outputDir).toBe(path.join(outputBaseDir, "org-b", "service", "aaa1111..sharedsha"));
    expect(
      PrDataSchema.parse(JSON.parse(readFileSync(resA.outputPath, "utf8"))).pullRequest?.title,
    ).toBe("Service A change");
    expect(
      PrDataSchema.parse(JSON.parse(readFileSync(resB.outputPath, "utf8"))).pullRequest?.title,
    ).toBe("Service B change");
  });
});
