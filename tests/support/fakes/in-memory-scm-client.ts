import type { PullRequestRef, ScmClient } from "../../../src/core/ports/index.js";
import { PrDataSchema, type PullRequestData } from "../../../src/core/schemas/index.js";

export class InMemoryScmClient implements ScmClient {
  /** What every repository answers when asked whether it is public; an Error is thrown. */
  publicAnswer: boolean | Error = true;
  private readonly pullRequests = new Map<string, PullRequestData>();
  readonly requestedPullRequests: Array<PullRequestRef> = [];

  private key(repo: string, prNumber: number): string {
    return `${repo.toLowerCase()}#${prNumber}`;
  }

  register(pr: PullRequestData): this {
    PrDataSchema.parse(pr);
    this.pullRequests.set(this.key(pr.repo, pr.pullRequest.number), structuredClone(pr));
    return this;
  }

  async getPullRequest(ref: PullRequestRef): Promise<PullRequestData> {
    this.requestedPullRequests.push({ repo: ref.repo, prNumber: ref.prNumber });
    return structuredClone(this.find(ref));
  }

  async getHeadSha(ref: PullRequestRef): Promise<string> {
    return this.find(ref).headSha;
  }

  private find(ref: PullRequestRef): PullRequestData {
    const found = this.pullRequests.get(this.key(ref.repo, ref.prNumber));
    if (found === undefined) {
      throw new Error(`Pull request ${ref.repo}#${ref.prNumber} not found in InMemoryScmClient.`);
    }
    return found;
  }

  async isPublicRepository(_repo: string): Promise<boolean> {
    if (this.publicAnswer instanceof Error) throw this.publicAnswer;
    return this.publicAnswer;
  }
}
