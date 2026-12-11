import { describe, expect, it } from "vitest";
import { parseGitHubRemoteUrl } from "./run-cli.js";

describe("parseGitHubRemoteUrl", () => {
  it("extracts owner/name from HTTPS and SSH GitHub remotes including dotted repository names", () => {
    expect(parseGitHubRemoteUrl("https://github.com/vercel/next.js.git")).toBe("vercel/next.js");
    expect(parseGitHubRemoteUrl("https://github.com/vercel/next.js/")).toBe("vercel/next.js");
    expect(parseGitHubRemoteUrl("git@github.com:org/repo.js")).toBe("org/repo.js");
    expect(parseGitHubRemoteUrl("git@github.com:Kei-naga/PR-Storyboard.git\n")).toBe(
      "Kei-naga/PR-Storyboard",
    );
  });

  it("returns undefined for non-GitHub remotes", () => {
    expect(parseGitHubRemoteUrl("https://gitlab.com/org/repo.git")).toBeUndefined();
    expect(parseGitHubRemoteUrl("")).toBeUndefined();
  });
});
