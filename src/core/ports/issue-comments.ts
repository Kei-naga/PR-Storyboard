import type { PullRequestRef } from "./scm.js";

export interface IssueComment {
  id: number;
  body: string;
  author?: string;
}

/** The comment operations of a pull request's conversation. */
export interface IssueCommentsPort {
  list(ref: PullRequestRef): Promise<Array<IssueComment>>;
  create(ref: PullRequestRef, body: string): Promise<IssueComment>;
  update(ref: PullRequestRef, commentId: number, body: string): Promise<IssueComment>;
}
