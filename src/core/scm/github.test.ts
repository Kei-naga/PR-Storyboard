import { describe, expect, it } from "vitest";
import { resolveGitHubToken } from "./github.js";

describe("resolveGitHubToken", () => {
  it("prefers explicit token over environment variables and gh CLI", () => {
    const token = resolveGitHubToken({
      token: "  explicit-token  ",
      env: { GITHUB_TOKEN: "env-gh", GH_TOKEN: "env-gh-alt" },
      execGhAuthToken: () => "cli-token",
    });
    expect(token).toBe("explicit-token");
  });

  it("uses GITHUB_TOKEN, then GH_TOKEN, then gh auth token fallback", () => {
    expect(
      resolveGitHubToken({
        env: { GITHUB_TOKEN: "from-github-token", GH_TOKEN: "from-gh-token" },
        execGhAuthToken: () => "from-cli",
      }),
    ).toBe("from-github-token");

    expect(
      resolveGitHubToken({
        env: { GH_TOKEN: "from-gh-token" },
        execGhAuthToken: () => "from-cli",
      }),
    ).toBe("from-gh-token");

    expect(
      resolveGitHubToken({
        env: {},
        execGhAuthToken: () => "from-cli\n",
      }),
    ).toBe("from-cli");
  });

  it("throws an actionable error when neither env token nor gh CLI token is available", () => {
    expect(() =>
      resolveGitHubToken({
        env: {},
        execGhAuthToken: () => {
          throw new Error("gh not authenticated");
        },
      }),
    ).toThrow(/options\.token.*GITHUB_TOKEN.*GH_TOKEN.*gh auth login/i);
  });
});
