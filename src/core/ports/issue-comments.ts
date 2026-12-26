import type { PullRequestRef } from "./scm.js";

export interface IssueComment {
  id: number;
  body: string;
  author?: string;
  /** Whether the repository gave its author a role: an owner, member, collaborator or app. */
  trustedAuthor: boolean;
}

/** The comment operations of a pull request's conversation. */
export interface IssueCommentsPort {
  /** The login that writes the comments, or undefined when the token does not tell it. */
  currentUser(): Promise<string | undefined>;
  list(ref: PullRequestRef): Promise<Array<IssueComment>>;
  create(ref: PullRequestRef, body: string): Promise<IssueComment>;
  update(ref: PullRequestRef, commentId: number, body: string): Promise<IssueComment>;
}
