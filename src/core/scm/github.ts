import { execFileSync } from "node:child_process";
import { Octokit } from "@octokit/rest";
import { CONFIG_PATH, GITATTRIBUTES_PATH } from "../analyze/index.js";
import { type PullRequestRef, parseRepoSlug, type ScmClient } from "../ports/index.js";
import {
  type BaseSettings,
  type PrCommit,
  PrDataSchema,
  type PrFile,
  type PrFileStatus,
  type PullRequestData,
  type PullRequestMeta,
  SCHEMA_VERSION,
} from "../schemas/index.js";

const GITHUB_REST_MAX_COMMITS = 250;
const GITHUB_REST_MAX_FILES = 3000;

export interface ResolveGitHubTokenOptions {
  token?: string;
  env?: Readonly<Record<string, string | undefined>>;
  execGhAuthToken?: () => string;
}

export interface GitHubScmClientOptions extends ResolveGitHubTokenOptions {
  baseUrl?: string;
  fetch?: typeof globalThis.fetch;
  onWarning?: (message: string) => void;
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
  private readonly onWarning: (message: string) => void;

  constructor(options: GitHubScmClientOptions = {}) {
    const token = resolveGitHubToken(options);
    this.octokit = new Octokit({
      auth: token,
      ...(options.baseUrl !== undefined ? { baseUrl: options.baseUrl } : {}),
      ...(options.fetch !== undefined ? { request: { fetch: options.fetch } } : {}),
    });
    this.onWarning = options.onWarning ?? ((message) => console.warn(message));
  }

  async getPullRequest(ref: PullRequestRef): Promise<PullRequestData> {
    const { owner, name } = parseRepoSlug(ref.repo);

    // Fetch PR metadata before paginating commits/files so auth, 404, or rate-limit
    // errors fail fast without wasting two extra API calls.
    const pr = await this.fetchPullRequest(ref);

    // GitHub's REST API hard-caps listCommits at 250 and listFiles at 3000
    // without returning a rel="next" link; we warn below when counts indicate
    // truncation instead of silently hiding missing PR data.
    const [rawCommits, rawFiles, headFiles, baseSettings] = await Promise.all([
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
      this.listHeadFiles(owner, name, pr.head.sha),
      this.readBaseSettings(owner, name, pr.base.sha),
    ]);

    if (
      rawCommits.length >= GITHUB_REST_MAX_COMMITS ||
      (typeof pr.commits === "number" && pr.commits > rawCommits.length)
    ) {
      this.onWarning(
        `GitHub REST API returned ${rawCommits.length} commits for ${owner}/${name}#${ref.prNumber}` +
          `${typeof pr.commits === "number" ? ` (PR reports ${pr.commits})` : ""}; ` +
          `GitHub caps pull request commits at ${GITHUB_REST_MAX_COMMITS}.`,
      );
    }
    if (
      rawFiles.length >= GITHUB_REST_MAX_FILES ||
      (typeof pr.changed_files === "number" && pr.changed_files > rawFiles.length)
    ) {
      this.onWarning(
        `GitHub REST API returned ${rawFiles.length} files for ${owner}/${name}#${ref.prNumber}` +
          `${typeof pr.changed_files === "number" ? ` (PR reports ${pr.changed_files})` : ""}; ` +
          `GitHub caps pull request files at ${GITHUB_REST_MAX_FILES}.`,
      );
    }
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

    const pullRequest: PullRequestMeta = {
      number: pr.number,
      title: pr.title,
      body: pr.body ?? "",
      ...(pr.html_url !== undefined ? { url: pr.html_url } : {}),
      ...(pr.user?.login !== undefined ? { author: pr.user.login } : {}),
    };
    const change = PrDataSchema.parse({
      schemaVersion: SCHEMA_VERSION,
      repo: `${owner}/${name}`,
      baseSha: pr.base.sha,
      headSha: pr.head.sha,
      pullRequest,
      commits,
      files,
      ...(headFiles !== undefined ? { headFiles } : {}),
      baseSettings,
    });
    return { ...change, pullRequest };
  }

  async getHeadSha(ref: PullRequestRef): Promise<string> {
    return (await this.fetchPullRequest(ref)).head.sha;
  }

  async isPublicRepository(repo: string): Promise<boolean> {
    const { owner, name } = parseRepoSlug(repo);
    const { data } = await this.octokit.rest.repos.get({ owner, repo: name });
    // Older GitHub Enterprise servers report no visibility.
    return data.private === false && (data.visibility ?? "public") === "public";
  }

  private async fetchPullRequest(ref: PullRequestRef) {
    if (!Number.isInteger(ref.prNumber) || ref.prNumber < 1) {
      throw new RangeError(`Invalid pull request number: ${String(ref.prNumber)}`);
    }
    const { owner, name } = parseRepoSlug(ref.repo);
    const { data } = await this.octokit.rest.pulls.get({
      owner,
      repo: name,
      pull_number: ref.prNumber,
    });
    return data;
  }

  private async readBaseSettings(
    owner: string,
    repo: string,
    baseSha: string,
  ): Promise<BaseSettings> {
    const [config, gitattributes] = await Promise.all(
      [CONFIG_PATH, GITATTRIBUTES_PATH].map((path) => this.readFile(owner, repo, path, baseSha)),
    );
    return {
      ...(config !== undefined ? { config } : {}),
      ...(gitattributes !== undefined ? { gitattributes } : {}),
    };
  }

  /** The text of a file, or undefined when there is none. Any other failure rejects. */
  private async readFile(
    owner: string,
    repo: string,
    path: string,
    ref: string,
  ): Promise<string | undefined> {
    try {
      const { data } = await this.octokit.rest.repos.getContent({
        owner,
        repo,
        path,
        ref,
        mediaType: { format: "raw" },
      });
      // The types describe the default format; a directory still comes as a list.
      const content: unknown = data;
      return typeof content === "string" ? content : undefined;
    } catch (error) {
      if (error instanceof Error && "status" in error && error.status === 404) return undefined;
      throw error;
    }
  }

  // The head listing only widens which unchanged tests may back a behavior change, so losing it
  // degrades the board instead of failing the collection.
  private async listHeadFiles(
    owner: string,
    repo: string,
    headSha: string,
  ): Promise<Array<string> | undefined> {
    try {
      const { data } = await this.octokit.rest.git.getTree({
        owner,
        repo,
        tree_sha: headSha,
        recursive: "1",
      });
      if (data.truncated) {
        this.onWarning(
          `GitHub truncated the file tree of ${owner}/${repo}@${headSha}; tests outside the returned part cannot back a behavior change.`,
        );
      }
      // Git allows a whitespace-only file name, which PrData rejects; such a file is never a test.
      return data.tree.flatMap((entry) =>
        entry.type === "blob" && entry.path !== undefined && /\S/.test(entry.path)
          ? [entry.path]
          : [],
      );
    } catch (error) {
      this.onWarning(
        `Could not list the files of ${owner}/${repo}@${headSha} (${error instanceof Error ? error.message : String(error)}); only tests the PR changes can back a behavior change.`,
      );
      return undefined;
    }
  }
}
