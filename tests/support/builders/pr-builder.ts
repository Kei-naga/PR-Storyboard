import {
  type BaseSettings,
  type PrCommit,
  PrDataSchema,
  type PrFile,
  type PullRequestData,
  type PullRequestMeta,
  SCHEMA_VERSION,
} from "../../../src/core/schemas/index.js";

export class PrBuilder {
  private repo = "example/app";
  private number = 1;
  private title = "Sample pull request";
  private body = "Describes the change.";
  private url: string | undefined = "https://github.com/example/app/pull/1";
  private author: string | undefined = "octocat";
  private baseSha = "aaaa1111";
  private headSha = "bbbb2222";
  private baseSettings: BaseSettings | undefined;
  private commits: Array<PrCommit> = [
    {
      sha: "bbbb2222",
      message: "Apply change",
      author: "octocat",
      committedAt: "2026-01-01T00:00:00Z",
    },
  ];
  private files: Array<PrFile> = [
    {
      path: "src/index.ts",
      status: "modified",
      additions: 10,
      deletions: 2,
      patch: "@@ -1,3 +1,11 @@\n+export const ok = true;\n",
    },
  ];

  withRepo(repo: string): this {
    this.repo = repo;
    this.url = `https://github.com/${repo}/pull/${this.number}`;
    return this;
  }

  withNumber(number: number): this {
    this.number = number;
    this.url = `https://github.com/${this.repo}/pull/${number}`;
    return this;
  }

  withTitle(title: string): this {
    this.title = title;
    return this;
  }

  withBody(body: string): this {
    this.body = body;
    return this;
  }

  withAuthor(author: string | undefined): this {
    this.author = author;
    return this;
  }

  withShas(baseSha: string, headSha: string): this {
    this.baseSha = baseSha;
    this.headSha = headSha;
    return this;
  }

  withBaseSettings(baseSettings: BaseSettings): this {
    this.baseSettings = baseSettings;
    return this;
  }

  withCommits(commits: ReadonlyArray<PrCommit>): this {
    this.commits = commits.map((commit) => ({ ...commit }));
    return this;
  }

  withFiles(files: ReadonlyArray<PrFile>): this {
    this.files = files.map((file) => ({ ...file }));
    return this;
  }

  addFile(file: PrFile): this {
    this.files.push({ ...file });
    return this;
  }

  build(): PullRequestData {
    const pullRequest: PullRequestMeta = {
      number: this.number,
      title: this.title,
      body: this.body,
      ...(this.url !== undefined ? { url: this.url } : {}),
      ...(this.author !== undefined ? { author: this.author } : {}),
    };
    const change = PrDataSchema.parse({
      schemaVersion: SCHEMA_VERSION,
      repo: this.repo,
      pullRequest,
      baseSha: this.baseSha,
      headSha: this.headSha,
      commits: this.commits.map((commit) => ({ ...commit })),
      files: this.files.map((file) => ({ ...file })),
      ...(this.baseSettings !== undefined ? { baseSettings: this.baseSettings } : {}),
    });
    return { ...change, pullRequest };
  }
}

export function buildPr(): PrBuilder {
  return new PrBuilder();
}
