import { execFileSync } from "node:child_process";
import { Octokit } from "@octokit/rest";
import { type PullRequestRef, parseRepoSlug, type ScmClient } from "../ports/index.js";
import {
  type PrCommit,
  type PrData,
  PrDataSchema,
  type PrFile,
  type PrFileStatus,
  SCHEMA_VERSION,
} from "../schemas/index.js";

export interface ResolveGitHubTokenOptions {
  token?: string;
  env?: Readonly<Record<string, string | undefined>>;
  execGhAuthToken?: () => string;
}

export interface GitHubScmClientOptions extends ResolveGitHubTokenOptions {
  baseUrl?: string;
  fetch?: typeof globalThis.fetch;
}

function defaultExecGhAuthToken(): string {
  return execFileSync("gh", ["auth", "token"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 5_000,
  });
}

function nonEmpty(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed !== undefined && trimmed.length > 0 ? trimmed : undefined;
}

export function resolveGitHubToken(options: ResolveGitHubTokenOptions = {}): string {
  const env = options.env ?? process.env;
  const fromDirectOrEnv =
    nonEmpty(options.token) ?? nonEmpty(env.GITHUB_TOKEN) ?? nonEmpty(env.GH_TOKEN);
  if (fromDirectOrEnv !== undefined) {
    return fromDirectOrEnv;
  }

  const runGh = options.execGhAuthToken ?? defaultExecGhAuthToken;
  try {
    const fromGh = nonEmpty(runGh());
    if (fromGh !== undefined) {
      return fromGh;
    }
  } catch {
    // Fall through to unified actionable error message below.
  }

  throw new Error(
    "GitHub authentication token not found. Pass options.token, set GITHUB_TOKEN or GH_TOKEN, or authenticate with `gh auth login`.",
  );
}

function mapGitHubFileStatus(status: string): PrFileStatus {
  switch (status) {
    case "added":
    case "copied":
      return "added";
    case "removed":
      return "deleted";
    case "renamed":
      return "renamed";
    default:
      return "modified";
  }
}

export class GitHubScmClient implements ScmClient {
  private readonly octokit: Octokit;

  constructor(options: GitHubScmClientOptions = {}) {
    const token = resolveGitHubToken(options);
    this.octokit = new Octokit({
      auth: token,
      ...(options.baseUrl !== undefined ? { baseUrl: options.baseUrl } : {}),
      ...(options.fetch !== undefined ? { request: { fetch: options.fetch } } : {}),
    });
  }

  async getPullRequest(ref: PullRequestRef): Promise<PrData> {
    if (!Number.isInteger(ref.prNumber) || ref.prNumber < 1) {
      throw new RangeError(`Invalid pull request number: ${String(ref.prNumber)}`);
    }
    const { owner, name } = parseRepoSlug(ref.repo);

    const [prResponse, rawCommits, rawFiles] = await Promise.all([
      this.octokit.rest.pulls.get({
        owner,
        repo: name,
        pull_number: ref.prNumber,
      }),
      this.octokit.paginate(this.octokit.rest.pulls.listCommits, {
        owner,
        repo: name,
        pull_number: ref.prNumber,
        per_page: 100,
      }),
      this.octokit.paginate(this.octokit.rest.pulls.listFiles, {
        owner,
        repo: name,
        pull_number: ref.prNumber,
        per_page: 100,
      }),
    ]);

    const pr = prResponse.data;
    const commits: Array<PrCommit> = rawCommits.map((item) => {
      const author = item.author?.login ?? item.commit.author?.name;
      const committedAt = item.commit.committer?.date ?? item.commit.author?.date;
      return {
        sha: item.sha,
        message: item.commit.message,
        ...(author !== undefined ? { author } : {}),
        ...(committedAt !== undefined ? { committedAt } : {}),
      };
    });

    const files: Array<PrFile> = rawFiles.map((item) => ({
      path: item.filename,
      status: mapGitHubFileStatus(item.status),
      ...(item.previous_filename !== undefined ? { previousPath: item.previous_filename } : {}),
      additions: item.additions,
      deletions: item.deletions,
      ...(item.patch !== undefined ? { patch: item.patch } : {}),
    }));

    return PrDataSchema.parse({
      schemaVersion: SCHEMA_VERSION,
      repo: `${owner}/${name}`,
      number: pr.number,
      title: pr.title,
      body: pr.body ?? "",
      ...(pr.html_url !== undefined ? { url: pr.html_url } : {}),
      ...(pr.user?.login !== undefined ? { author: pr.user.login } : {}),
      baseSha: pr.base.sha,
      headSha: pr.head.sha,
      commits,
      files,
    });
  }
}
