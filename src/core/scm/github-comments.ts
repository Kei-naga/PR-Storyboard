import { Octokit } from "@octokit/rest";
import {
  type IssueComment,
  type IssueCommentsPort,
  type PullRequestRef,
  parseRepoSlug,
} from "../ports/index.js";
import { type GitHubScmClientOptions, resolveGitHubToken } from "./github.js";

type GitHubIssueCommentsOptions = Omit<GitHubScmClientOptions, "onWarning">;

interface RestIssueComment {
  id: number;
  body?: string | null;
  user?: { login: string } | null;
}

function toIssueComment(comment: RestIssueComment): IssueComment {
  return {
    id: comment.id,
    body: comment.body ?? "",
    ...(comment.user ? { author: comment.user.login } : {}),
  };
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

  async list(ref: PullRequestRef): Promise<Array<IssueComment>> {
    const { owner, name } = parseRepoSlug(ref.repo);
    const comments = await this.octokit.paginate(this.octokit.rest.issues.listComments, {
      owner,
      repo: name,
      issue_number: ref.prNumber,
      per_page: 100,
    });
    return comments.map(toIssueComment);
  }

  async create(ref: PullRequestRef, body: string): Promise<IssueComment> {
    const { owner, name } = parseRepoSlug(ref.repo);
    const { data } = await this.octokit.rest.issues.createComment({
      owner,
      repo: name,
      issue_number: ref.prNumber,
      body,
    });
    return toIssueComment(data);
  }

  async update(ref: PullRequestRef, commentId: number, body: string): Promise<IssueComment> {
    const { owner, name } = parseRepoSlug(ref.repo);
    const { data } = await this.octokit.rest.issues.updateComment({
      owner,
      repo: name,
      comment_id: commentId,
      body,
    });
    return toIssueComment(data);
  }
}
