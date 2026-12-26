import path from "node:path";
import { describe, expect, it } from "vitest";
import { boardKeyOf, resolveArtifactDir, validateBoardKey } from "./board-store.js";

describe("validateBoardKey", () => {
  it("accepts valid repository slugs and safe commit SHAs", () => {
    expect(() =>
      validateBoardKey({ repo: "Kei-naga/PR-Storyboard", baseSha: "fff0000", sha: "abc1234" }),
    ).not.toThrow();
    expect(() =>
      validateBoardKey({ repo: "org.team_1/repo.js", baseSha: "fff0000", sha: "dead_beef-01" }),
    ).not.toThrow();
  });

  it("rejects invalid repository slugs and unsafe commit SHAs", () => {
    for (const repo of ["", "only-name", "../repo", "owner/.."]) {
      expect(() => validateBoardKey({ repo, baseSha: "fff0000", sha: "abc1234" })).toThrow(
        RangeError,
      );
    }

    for (const sha of ["", "../escape", "a/b", "a\\b", "sha with space", "abc.def"]) {
      for (const range of [
        { baseSha: sha, sha: "abc1234" },
        { baseSha: "abc1234", sha },
      ]) {
        expect(() => validateBoardKey({ repo: "example/app", ...range })).toThrow(RangeError);
      }
    }
  });
});

describe("resolveArtifactDir", () => {
  it("resolves <baseDir>/<owner>/<name>/<base>..<head> with lowercase repo segments", () => {
    const baseDir = path.resolve("/tmp/storyboard");
    expect(
      resolveArtifactDir(baseDir, {
        repo: "Kei-naga/PR-Storyboard",
        baseSha: "fff0000",
        sha: "abc1234",
      }),
    ).toBe(path.join(baseDir, "kei-naga", "pr-storyboard", "fff0000..abc1234"));
  });

  it("saves a change in one place with or without a pull request, apart from every other range", () => {
    const change = { repo: "Example/App", baseSha: "24", headSha: "abc1234" };
    const pullRequest = { number: 24, title: "t", body: "" };
    const dirs = [
      change,
      { ...change, pullRequest },
      { ...change, baseSha: "24-abc1234" },
      { ...change, baseSha: "25" },
      { ...change, headSha: "abc1235" },
    ].map((each) => path.basename(resolveArtifactDir(path.resolve("/tmp"), boardKeyOf(each))));

    expect(dirs).toEqual([
      "24..abc1234",
      "24..abc1234",
      "24-abc1234..abc1234",
      "25..abc1234",
      "24..abc1235",
    ]);
  });

  it("rejects path-traversal repo slugs and unsafe sha values", () => {
    const baseDir = path.resolve("/tmp/storyboard");
    for (const repo of ["../repo", "owner/..", "owner/.", "a/b/c", "invalid-slug"]) {
      expect(() =>
        resolveArtifactDir(baseDir, { repo, baseSha: "fff0000", sha: "abc1234" }),
      ).toThrow(RangeError);
    }
    expect(() =>
      resolveArtifactDir(baseDir, { repo: "example/app", baseSha: "fff0000", sha: "../escape" }),
    ).toThrow(
      new RangeError('Unsafe commit SHA "../escape" cannot be used in storage keys or paths.'),
    );
  });
});
