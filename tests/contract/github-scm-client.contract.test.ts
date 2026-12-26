import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GitHubScmClient, PrDataSchema } from "../../src/core/index.js";

const PULL_REQUEST = readFileSync(path.resolve("tests/fixtures/github/pull-request.json"), "utf8");
const REF = { repo: "example/app", prNumber: 42 };
const token = "test-token-value";

let repoDir: string;
let baseSha: string;
let headSha: string;

function git(...args: ReadonlyArray<string>): string {
  return execFileSync("git", args, { cwd: repoDir, encoding: "utf8" }).trim();
}

function commit(message: string, content: string): string {
  writeFileSync(path.join(repoDir, "session.ts"), content);
  git("add", "--all");
  git("-c", "commit.gpgsign=false", "commit", "--quiet", "-m", message);
  return git("rev-parse", "HEAD");
}

beforeAll(() => {
  repoDir = mkdtempSync(path.join(os.tmpdir(), "behavvy-github-scm-"));
  git("init", "--quiet", "-b", "main");
  git("config", "user.name", "Test Author");
  git("config", "user.email", "test@example.com");
  git("config", "core.autocrlf", "false");
  baseSha = commit("Base", "local\n");
  headSha = commit("Head", "cookie\n");
});

afterAll(() => {
  rmSync(repoDir, { recursive: true, force: true });
});

/** Answers with the recorded pull request, at the commits of the local clone. */
function createRecordedFetch(options: { nullBody?: boolean; statusCode?: number } = {}) {
  const requests: Array<{ path: string; authHeader: string | null }> = [];

  const recordedFetch: typeof globalThis.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const { pathname } = new URL(url);
    requests.push({
      path: pathname,
      authHeader: new Headers(init?.headers).get("authorization"),
    });
    if (options.statusCode !== undefined || pathname !== "/repos/example/app/pulls/42") {
      return Response.json({ message: "Not Found" }, { status: options.statusCode ?? 404 });
    }
    return Response.json({
      ...JSON.parse(PULL_REQUEST),
      base: { sha: baseSha },
      head: { sha: headSha },
      ...(options.nullBody ? { body: null } : {}),
    });
  };

  return { recordedFetch, requests };
}

describe("GitHubScmClient contract against recorded GitHub REST API fixtures", () => {
  it("joins what GitHub says about a pull request with the diff in the clone", async () => {
    const { recordedFetch, requests } = createRecordedFetch();
    const client = new GitHubScmClient({ token, fetch: recordedFetch, repoDir });

    const pr = await client.getPullRequest(REF);

    expect(PrDataSchema.parse(pr)).toEqual({
      schemaVersion: 3,
      repo: "example/app",
      baseSha,
      headSha,
      pullRequest: {
        number: 42,
        title: "Migrate session cookies to HttpOnly",
        body: "Moves session tokens out of localStorage and into HttpOnly cookies.",
        url: "https://github.com/example/app/pull/42",
        author: "octocat",
      },
      commits: [
        { sha: headSha, message: "Head", author: "Test Author", committedAt: expect.any(String) },
      ],
      files: [
        {
          path: "session.ts",
          status: "modified",
          additions: 1,
          deletions: 1,
          patch: "@@ -1 +1 @@\n-local\n+cookie",
        },
      ],
      headFiles: ["session.ts"],
      baseSettings: {},
    });
    expect(requests).toEqual([
      { path: "/repos/example/app/pulls/42", authHeader: `token ${token}` },
    ]);
  });

  it("reads the current head with a single request", async () => {
    const { recordedFetch, requests } = createRecordedFetch();
    const client = new GitHubScmClient({ token, fetch: recordedFetch, repoDir });

    expect(await client.getHeadSha(REF)).toBe(headSha);
    expect(requests.map((request) => request.path)).toEqual(["/repos/example/app/pulls/42"]);
  });

  it("normalizes a null PR body from GitHub API to an empty string", async () => {
    const { recordedFetch } = createRecordedFetch({ nullBody: true });
    const client = new GitHubScmClient({ token, fetch: recordedFetch, repoDir });

    expect((await client.getPullRequest(REF)).pullRequest.body).toBe("");
  });

  it("propagates GitHub API errors when a PR cannot be fetched, without reading the clone", async () => {
    const { recordedFetch, requests } = createRecordedFetch({ statusCode: 404 });
    const client = new GitHubScmClient({
      token,
      fetch: recordedFetch,
      repoDir: path.join(repoDir, "missing"),
    });

    await expect(client.getPullRequest(REF)).rejects.toThrow(/Not Found/i);
    expect(requests).toHaveLength(1);
  });

  it.each([
    ["a public repository", { private: false, visibility: "public" }, true],
    ["a server that reports no visibility", { private: false }, true],
    ["a private repository", { private: true, visibility: "private" }, false],
    ["an internal repository", { private: true, visibility: "internal" }, false],
    [
      "an internal repository not marked private",
      { private: false, visibility: "internal" },
      false,
    ],
    ["a response without either field", {}, false],
  ])("tells whether %s is public", async (_name, payload, expected) => {
    const urls: Array<string> = [];
    const client = new GitHubScmClient({
      token,
      repoDir,
      fetch: async (input) => {
        urls.push(String(input));
        return Response.json(payload);
      },
    });

    expect(await client.isPublicRepository("example/app")).toBe(expected);
    expect(urls).toEqual(["https://api.github.com/repos/example/app"]);
  });

  it("propagates GitHub API errors when the repository cannot be read", async () => {
    const client = new GitHubScmClient({
      token,
      repoDir,
      fetch: async () => Response.json({ message: "Not Found" }, { status: 404 }),
    });

    await expect(client.isPublicRepository("example/app")).rejects.toThrow(/Not Found/);
  });
});
