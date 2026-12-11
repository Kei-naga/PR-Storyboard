import { describe, expect, it } from "vitest";
import { validateBoardKey } from "./board-store.js";

describe("validateBoardKey", () => {
  it("accepts valid repository slugs, positive integer PR numbers, and safe sha values", () => {
    expect(() =>
      validateBoardKey({ repo: "Kei-naga/PR-Storyboard", prNumber: 1, sha: "abc1234" }),
    ).not.toThrow();
    expect(() =>
      validateBoardKey({ repo: "org.team_1/repo.js", prNumber: 999, sha: "dead_beef-01" }),
    ).not.toThrow();
  });

  it("rejects invalid repo slugs, non-positive or non-integer PR numbers, and unsafe sha values", () => {
    for (const repo of ["", "only-name", "../repo", "owner/.."]) {
      expect(() => validateBoardKey({ repo, prNumber: 1, sha: "abc1234" })).toThrow(RangeError);
    }

    for (const prNumber of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => validateBoardKey({ repo: "example/app", prNumber, sha: "abc1234" })).toThrow(
        RangeError,
      );
    }

    for (const sha of ["", "../escape", "a/b", "a\\b", "sha with space", "abc.def"]) {
      expect(() => validateBoardKey({ repo: "example/app", prNumber: 1, sha })).toThrow(RangeError);
    }
  });
});
