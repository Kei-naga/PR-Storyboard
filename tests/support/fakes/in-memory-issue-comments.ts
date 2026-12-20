import type { IssueComment, IssueCommentsPort, PullRequestRef } from "../../../src/core/index.js";

function keyOf(ref: PullRequestRef): string {
  return `${ref.repo.toLowerCase()}#${ref.prNumber}`;
}

/** A pull request conversation held in memory; every comment it creates is by `author`. */
export class InMemoryIssueComments implements IssueCommentsPort {
  private readonly threads = new Map<string, Array<IssueComment>>();
  private nextId = 1;

  constructor(private readonly author = "github-actions[bot]") {}

  seed(ref: PullRequestRef, comment: Omit<IssueComment, "id">): IssueComment {
    const created = { ...comment, id: this.nextId++ };
    this.thread(ref).push(created);
    return created;
  }

  comments(ref: PullRequestRef): Array<IssueComment> {
    return this.thread(ref).map((comment) => ({ ...comment }));
  }

  async list(ref: PullRequestRef): Promise<Array<IssueComment>> {
    return this.comments(ref);
  }

  async create(ref: PullRequestRef, body: string): Promise<IssueComment> {
    return { ...this.seed(ref, { body, author: this.author }) };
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
