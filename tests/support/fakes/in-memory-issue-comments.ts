import type { IssueComment, IssueCommentsPort, PullRequestRef } from "../../../src/core/index.js";

function keyOf(ref: PullRequestRef): string {
  return `${ref.repo.toLowerCase()}#${ref.prNumber}`;
}

export interface InMemoryIssueCommentsOptions {
  /** Whether the repository trusts `author` (default true). */
  trustedAuthor?: boolean;
  /** False for a token that GitHub does not tell its user, such as the one of Actions. */
  knowsCurrentUser?: boolean;
}

/** A pull request conversation held in memory; every comment it creates is by `author`. */
export class InMemoryIssueComments implements IssueCommentsPort {
  private readonly threads = new Map<string, Array<IssueComment>>();
  private nextId = 1;

  constructor(
    private readonly author = "github-actions[bot]",
    private readonly options: InMemoryIssueCommentsOptions = {},
  ) {}

  seed(ref: PullRequestRef, comment: Omit<IssueComment, "id">): IssueComment {
    const created = { ...comment, id: this.nextId++ };
    this.thread(ref).push(created);
    return created;
  }

  comments(ref: PullRequestRef): Array<IssueComment> {
    return this.thread(ref).map((comment) => ({ ...comment }));
  }

  async currentUser(): Promise<string | undefined> {
    return this.options.knowsCurrentUser === false ? undefined : this.author;
  }

  async list(ref: PullRequestRef): Promise<Array<IssueComment>> {
    return this.comments(ref);
  }

  async create(ref: PullRequestRef, body: string): Promise<IssueComment> {
    const trustedAuthor = this.options.trustedAuthor ?? true;
    return { ...this.seed(ref, { body, author: this.author, trustedAuthor }) };
  }

  async update(ref: PullRequestRef, commentId: number, body: string): Promise<IssueComment> {
    const comment = this.thread(ref).find((entry) => entry.id === commentId);
    if (comment === undefined) {
      throw new Error(`No comment ${commentId} on ${keyOf(ref)}.`);
    }
    comment.body = body;
    return { ...comment };
  }

  private thread(ref: PullRequestRef): Array<IssueComment> {
    const key = keyOf(ref);
    let thread = this.threads.get(key);
    if (thread === undefined) {
      thread = [];
      this.threads.set(key, thread);
    }
    return thread;
  }
}
