import {
  type Facts,
  type PullRequestData,
  type PullRequestRef,
  parseRepoSlug,
  type ScmClient,
} from "../core/index.js";

/** A pull request at the two commits `start_board` analyzed. */
export interface ChangeId extends PullRequestRef {
  baseSha: string;
  headSha: string;
}

export interface PinnedChange {
  id: string;
  pr: PullRequestData;
  facts: Facts;
}

export class ChangeError extends Error {
  constructor(
    readonly code: "INVALID_CHANGE" | "CHANGE_MOVED",
    message: string,
  ) {
    super(message);
    this.name = "ChangeError";
  }
}

const CHANGE_ID = /^([^#]+)#([1-9]\d{0,14})@([\w-]+)\.\.([\w-]+)$/;
const MAX_KEPT_CHANGES = 4;

function formatChangeId({ repo, prNumber, baseSha, headSha }: ChangeId): string {
  return `${repo}#${prNumber}@${baseSha}..${headSha}`;
}

function isRepoSlug(text: string): boolean {
  try {
    parseRepoSlug(text);
    return true;
  } catch {
    return false;
  }
}

export function parseChangeId(text: string): ChangeId {
  const [, repo, prNumber, baseSha, headSha] = CHANGE_ID.exec(text.trim()) ?? [];
  if (
    repo === undefined ||
    prNumber === undefined ||
    baseSha === undefined ||
    headSha === undefined ||
    !isRepoSlug(repo)
  ) {
    throw new ChangeError(
      "INVALID_CHANGE",
      "`change` must be the value that start_board returned.",
    );
  }
  return { repo, prNumber: Number(prNumber), baseSha, headSha };
}

function moved({ repo, prNumber }: PullRequestRef, commit: "head" | "base"): ChangeError {
  return new ChangeError(
    "CHANGE_MOVED",
    `The ${commit} of ${repo}#${prNumber} moved after it was read. Nothing was written. Call start_board again and check the narrative against the new change.`,
  );
}

/** Reads and analyzes pull requests, and keeps the latest results for the calls that follow. */
export class PinnedChanges {
  // Least recently used first.
  private readonly kept = new Map<string, PinnedChange>();

  constructor(
    private readonly scm: ScmClient,
    private readonly analyze: (pr: PullRequestData) => Promise<Facts>,
  ) {}

  /** Always reads the pull request anew: its title and body change without a new commit. */
  start(ref: PullRequestRef): Promise<PinnedChange> {
    return this.load(ref);
  }

  /** The change `text` names. Throws once the pull request has another head. */
  async resume(text: string): Promise<PinnedChange> {
    const expected = parseChangeId(text);
    const kept = this.kept.get(formatChangeId(expected));
    if (kept === undefined) return this.load(expected, expected);
    await this.requireHead(expected, expected.headSha);
    this.keep(kept);
    return kept;
  }

  /** Like `resume`, for a caller that needs no facts. */
  async requireCurrent(text: string): Promise<ChangeId> {
    const id = parseChangeId(text);
    await this.requireHead(id, id.headSha);
    return id;
  }

  private async load(ref: PullRequestRef, expected?: ChangeId): Promise<PinnedChange> {
    const pr = await this.scm.getPullRequest(ref);
    if (expected !== undefined && pr.headSha !== expected.headSha) throw moved(ref, "head");
    if (expected !== undefined && pr.baseSha !== expected.baseSha) throw moved(ref, "base");
    // Fetching takes a while, and a push in the meantime would make this change out of date.
    await this.requireHead(ref, pr.headSha);
    const { repo, baseSha, headSha, pullRequest } = pr;
    const change = {
      id: formatChangeId({ repo, prNumber: pullRequest.number, baseSha, headSha }),
      pr,
      facts: await this.analyze(pr),
    };
    this.keep(change);
    return change;
  }

  private async requireHead(ref: PullRequestRef, headSha: string): Promise<void> {
    if ((await this.scm.getHeadSha(ref)) !== headSha) throw moved(ref, "head");
  }

  private keep(change: PinnedChange): void {
    this.kept.delete(change.id);
    this.kept.set(change.id, change);
    const [oldest] = this.kept.keys();
    if (this.kept.size > MAX_KEPT_CHANGES && oldest !== undefined) this.kept.delete(oldest);
  }
}
