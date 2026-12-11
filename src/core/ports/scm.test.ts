import { describe, expect, it } from "vitest";
import { parseRepoSlug } from "./scm.js";

describe("parseRepoSlug", () => {
  it("parses valid owner/name repository slugs", () => {
    expect(parseRepoSlug("Kei-naga/PR-Storyboard")).toEqual({
      owner: "Kei-naga",
      name: "PR-Storyboard",
    });
    expect(parseRepoSlug("org.team_1/repo.js")).toEqual({
      owner: "org.team_1",
      name: "repo.js",
    });
  });

  it("rejects malformed or path-traversal repository slugs", () => {
    for (const bad of ["", "only-name", "a/b/c", "../repo", "owner/..", "owner/.", "a b/c"]) {
      expect(() => parseRepoSlug(bad)).toThrow(RangeError);
    }
  });
});
