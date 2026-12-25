import type { PullRequestData } from "../schemas/index.js";

export interface RepoRef {
  owner: string;
  name: string;
}

export interface PullRequestRef {
  repo: string;
  prNumber: number;
}

export interface ScmClient {
  getPullRequest(ref: PullRequestRef): Promise<PullRequestData>;
  /** The commit the pull request's head is at now. */
  getHeadSha(ref: PullRequestRef): Promise<string>;
  /** Whether anyone can read the repository; rejects when that cannot be told. */
  isPublicRepository(repo: string): Promise<boolean>;
}

const VALID_REPO_SEGMENT = /^[A-Za-z0-9._-]+$/;

export function parseRepoSlug(repo: string): RepoRef {
  const parts = repo.split("/");
  if (parts.length !== 2) {
    throw new RangeError(`Invalid repository slug "${repo}": expected "owner/name".`);
  }
  const [owner, name] = parts;
  if (
    owner === undefined ||
    name === undefined ||
    !VALID_REPO_SEGMENT.test(owner) ||
    !VALID_REPO_SEGMENT.test(name) ||
    owner === "." ||
    owner === ".." ||
    name === "." ||
    name === ".."
  ) {
    throw new RangeError(`Invalid repository slug "${repo}": expected "owner/name".`);
  }
  return { owner, name };
}
