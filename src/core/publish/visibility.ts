import type { StoryboardConfig } from "../analyze/index.js";
import type { ScmClient } from "../ports/index.js";

export interface PagesRefusal {
  code: "REPOSITORY_NOT_PUBLIC" | "VISIBILITY_UNKNOWN";
  message: string;
}

const HOW_TO_ALLOW =
  "Nothing was published. If the people responsible for the repository accept that, they can set `publish.allow_private_pages: true` in its Behavvy config (.behavvy.yml by default).";

/**
 * Why the boards of `repo` must not go to GitHub Pages, or undefined when they may (ADR-0030).
 * Call it before the first write: a pushed board stays in the branch history.
 */
export async function refusePrivatePages(
  scm: Pick<ScmClient, "isPublicRepository">,
  repo: string,
  config: StoryboardConfig | undefined,
): Promise<PagesRefusal | undefined> {
  if (config?.publish?.allowPrivatePages === true) return undefined;
  try {
    if (await scm.isPublicRepository(repo)) return undefined;
  } catch (error) {
    return {
      code: "VISIBILITY_UNKNOWN",
      message: `Could not check whether ${repo} is public (${error instanceof Error ? error.message : String(error)}), and GitHub Pages may show its boards to anyone. ${HOW_TO_ALLOW}`,
    };
  }
  return {
    code: "REPOSITORY_NOT_PUBLIC",
    message: `${repo} is not public, but GitHub Pages may show its boards to anyone. ${HOW_TO_ALLOW}`,
  };
}
