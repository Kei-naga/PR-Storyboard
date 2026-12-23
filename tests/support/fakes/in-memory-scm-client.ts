import type { PullRequestRef, ScmClient } from "../../../src/core/ports/index.js";
import { type PrData, PrDataSchema } from "../../../src/core/schemas/index.js";

export class InMemoryScmClient implements ScmClient {
  /** What every repository answers when asked whether it is public; an Error is thrown. */
  publicAnswer: boolean | Error = true;
  private readonly pullRequests = new Map<string, PrData>();
  readonly requestedPullRequests: Array<PullRequestRef> = [];

  private key(repo: string, prNumber: number): string {
    return `${repo.toLowerCase()}#${prNumber}`;
  }

  register(pr: PrData): this {
    const validated = PrDataSchema.parse(pr);
    this.pullRequests.set(this.key(validated.repo, validated.number), structuredClone(validated));
    return this;
  }

  async getPullRequest(ref: PullRequestRef): Promise<PrData> {
    this.requestedPullRequests.push({ repo: ref.repo, prNumber: ref.prNumber });
    const found = this.pullRequests.get(this.key(ref.repo, ref.prNumber));
    if (found === undefined) {
      throw new Error(`Pull request ${ref.repo}#${ref.prNumber} not found in InMemoryScmClient.`);
    }
    return structuredClone(found);
  }

  async isPublicRepository(_repo: string): Promise<boolean> {
    if (this.publicAnswer instanceof Error) throw this.publicAnswer;
    return this.publicAnswer;
  }
}
