import { Octokit } from "@octokit/rest";
import {
  type IssueComment,
  type IssueCommentsPort,
  type PullRequestRef,
  parseRepoSlug,
} from "../ports/index.js";
import { type GitHubScmClientOptions, resolveGitHubToken } from "./github.js";

type GitHubIssueCommentsOptions = Omit<GitHubScmClientOptions, "repoDir">;

interface RestIssueComment {
  id: number;
  body?: string | null;
  user?: { login: string; type?: string } | null;
  author_association?: string;
}

const TRUSTED_ASSOCIATIONS: ReadonlySet<string> = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);
const INSTALLATION_TOKEN_REFUSAL = "Resource not accessible by integration";

function hasTrustedAuthor({ user, author_association }: RestIssueComment): boolean {
  if (!user) return false;
  // GitHub gives apps no role (github-actions[bot] is a CONTRIBUTOR or NONE), but an app can only
  // comment where someone who runs the repository installed it.
  return user.type === "Bot" || TRUSTED_ASSOCIATIONS.has(author_association ?? "");
}

function toIssueComment(comment: RestIssueComment): IssueComment {
  return {
    id: comment.id,
    body: comment.body ?? "",
    ...(comment.user ? { author: comment.user.login } : {}),
    trustedAuthor: hasTrustedAuthor(comment),
  };
}

function checkedId(value: number, label: string): number {
  if (!Number.isInteger(value) || value < 1) {
    throw new RangeError(`Invalid ${label}: ${String(value)}`);
  }
  return value;
}

export class GitHubIssueComments implements IssueCommentsPort {
  private readonly octokit: Octokit;

  constructor(options: GitHubIssueCommentsOptions = {}) {
    this.octokit = new Octokit({
      auth: resolveGitHubToken(options),
      ...(options.baseUrl !== undefined ? { baseUrl: options.baseUrl } : {}),
      ...(options.fetch !== undefined ? { request: { fetch: options.fetch } } : {}),
    });
  }

  async currentUser(): Promise<string | undefined> {
    try {
      return (await this.octokit.rest.users.getAuthenticated()).data.login;
    } catch (error) {
      // An installation token, such as the GITHUB_TOKEN of Actions, belongs to no user. The status
      // alone would not tell: rate limits and SSO answer 403 too, for a user we must not miss.
      if (error instanceof Error && error.message.includes(INSTALLATION_TOKEN_REFUSAL)) {
        return undefined;
      }
      throw error;
    }
  }

  async list(ref: PullRequestRef): Promise<Array<IssueComment>> {
    const { owner, name } = parseRepoSlug(ref.repo);
    const comments = await this.octokit.paginate(this.octokit.rest.issues.listComments, {
      owner,
      repo: name,
      issue_number: checkedId(ref.prNumber, "pull request number"),
      per_page: 100,
    });
    return comments.map(toIssueComment);
  }

  async create(ref: PullRequestRef, body: string): Promise<IssueComment> {
    const { owner, name } = parseRepoSlug(ref.repo);
    const { data } = await this.octokit.rest.issues.createComment({
      owner,
      repo: name,
      issue_number: checkedId(ref.prNumber, "pull request number"),
      body,
    });
    return toIssueComment(data);
  }

  async update(ref: PullRequestRef, commentId: number, body: string): Promise<IssueComment> {
    const { owner, name } = parseRepoSlug(ref.repo);
    const { data } = await this.octokit.rest.issues.updateComment({
      owner,
      repo: name,
      comment_id: checkedId(commentId, "comment id"),
      body,
    });
    return toIssueComment(data);
  }
}
