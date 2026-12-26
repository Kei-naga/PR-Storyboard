import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { GitHubScmClient, PrDataSchema } from "../../src/core/index.js";

const FIXTURES_DIR = path.resolve("tests/fixtures/github");

function readFixtureText(fileName: string): string {
  return readFileSync(path.join(FIXTURES_DIR, fileName), "utf8");
}

function createRecordedFetch(
  options: {
    nullBody?: boolean;
    statusCode?: number;
    commits?: number;
    changedFiles?: number;
    tree?: "complete" | "truncated" | "unavailable";
    /** What the repository answers for a path at the base commit; 404 for the others. */
    baseContents?: Record<string, () => Response>;
  } = {},
) {
  const requests: Array<{ url: string; authHeader: string | null }> = [];

  const recordedFetch: typeof globalThis.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const headers = new Headers(init?.headers);
    requests.push({ url, authHeader: headers.get("authorization") });

    if (options.statusCode !== undefined && options.statusCode >= 400) {
      return new Response(JSON.stringify({ message: "Not Found" }), {
        status: options.statusCode,
        headers: { "content-type": "application/json" },
      });
    }

    const parsedUrl = new URL(url);
    const page = parsedUrl.searchParams.get("page") ?? "1";

    if (parsedUrl.pathname === "/repos/example/app/pulls/42") {
      const payload = JSON.parse(readFixtureText("pull-request.json")) as Record<string, unknown>;
      if (options.nullBody) {
        payload.body = null;
      }
      if (options.commits !== undefined) {
        payload.commits = options.commits;
      }
      if (options.changedFiles !== undefined) {
        payload.changed_files = options.changedFiles;
      }
      return new Response(JSON.stringify(payload), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }

    if (parsedUrl.pathname === "/repos/example/app/pulls/42/commits") {
      if (page === "1") {
        return new Response(readFixtureText("commits-page-1.json"), {
          status: 200,
          headers: {
            "content-type": "application/json",
            link: '<https://api.github.com/repos/example/app/pulls/42/commits?per_page=100&page=2>; rel="next"',
          },
        });
      }
      return new Response(readFixtureText("commits-page-2.json"), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }

    if (parsedUrl.pathname === "/repos/example/app/pulls/42/files") {
      if (page === "1") {
        return new Response(readFixtureText("files-page-1.json"), {
          status: 200,
          headers: {
            "content-type": "application/json",
            link: '<https://api.github.com/repos/example/app/pulls/42/files?per_page=100&page=2>; rel="next"',
          },
        });
      }
      return new Response(readFixtureText("files-page-2.json"), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }

    if (
      parsedUrl.pathname ===
        "/repos/example/app/git/trees/2222222222222222222222222222222222222222" &&
      parsedUrl.searchParams.get("recursive") === "1" &&
      options.tree !== "unavailable"
    ) {
      const payload = JSON.parse(readFixtureText("git-tree.json")) as Record<string, unknown>;
      payload.truncated = options.tree === "truncated";
      return new Response(JSON.stringify(payload), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }

    const contentPath = parsedUrl.pathname.replace("/repos/example/app/contents/", "");
    const content = options.baseContents?.[contentPath];
    if (
      content !== undefined &&
      parsedUrl.searchParams.get("ref") === "1111111111111111111111111111111111111111" &&
      headers.get("accept")?.includes("raw") === true
    ) {
      return content();
    }

    return new Response(JSON.stringify({ message: `Unexpected path ${parsedUrl.pathname}` }), {
      status: 404,
      headers: { "content-type": "application/json" },
    });
  };

  return { recordedFetch, requests };
}

describe("GitHubScmClient contract against recorded GitHub REST API fixtures", () => {
  it("fetches paginated commits and files and maps them into schema-valid PrData", async () => {
    const { recordedFetch, requests } = createRecordedFetch();
    const client = new GitHubScmClient({
      token: "test-token-value",
      fetch: recordedFetch,
    });

    const pr = await client.getPullRequest({ repo: "example/app", prNumber: 42 });
    const parsed = PrDataSchema.parse(pr);

    expect(parsed.schemaVersion).toBe(3);
    expect(parsed.repo).toBe("example/app");
    expect(parsed.pullRequest?.number).toBe(42);
    expect(parsed.pullRequest?.title).toBe("Migrate session cookies to HttpOnly");
    expect(parsed.pullRequest?.body).toContain("HttpOnly cookies");
    expect(parsed.pullRequest?.author).toBe("octocat");
    expect(parsed.baseSha).toBe("1111111111111111111111111111111111111111");
    expect(parsed.headSha).toBe("2222222222222222222222222222222222222222");

    expect(parsed.commits).toHaveLength(2);
    expect(parsed.commits[0]).toEqual({
      sha: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      message: "Extract cookie serializer helper",
      author: "octocat",
      committedAt: "2026-06-01T10:05:00Z",
    });
    expect(parsed.commits[1]?.author).toBe("Contributor Name");

    expect(parsed.files).toHaveLength(4);
    expect(parsed.files.map((file) => ({ path: file.path, status: file.status }))).toEqual([
      { path: "src/auth/cookie.ts", status: "added" },
      { path: "src/auth/session.ts", status: "modified" },
      { path: "src/auth/legacy-storage.ts", status: "deleted" },
      { path: "src/auth/session-store.ts", status: "renamed" },
    ]);
    expect(parsed.files[3]?.previousPath).toBe("src/auth/storage.ts");
    expect(parsed.headFiles).toEqual(["src/auth/cookie.ts", "src/auth/session.test.ts"]);

    expect(parsed.baseSettings).toEqual({});

    expect(requests.length).toBe(8);
    expect(requests.every((req) => req.authHeader === "token test-token-value")).toBe(true);
  });

  const raw = (text: string) => () =>
    new Response(text, {
      status: 200,
      headers: { "content-type": "application/vnd.github.raw+json; charset=utf-8" },
    });

  it("reads the settings files at the base commit, and takes a directory for no file", async () => {
    const read = async (baseContents: Record<string, () => Response>) => {
      const { recordedFetch } = createRecordedFetch({ baseContents });
      const client = new GitHubScmClient({ token: "test-token-value", fetch: recordedFetch });
      return (await client.getPullRequest({ repo: "example/app", prNumber: 42 })).baseSettings;
    };

    expect(
      await read({
        ".behavvy.yml": raw("language: ja\n"),
        ".gitattributes": raw("gen/** linguist-generated\n"),
      }),
    ).toEqual({ config: "language: ja\n", gitattributes: "gen/** linguist-generated\n" });
    expect(
      await read({
        ".behavvy.yml": () => Response.json([{ type: "file", path: ".behavvy.yml/a" }]),
        ".gitattributes": raw(""),
      }),
    ).toEqual({ gitattributes: "" });
  });

  it("fails rather than going on without settings it could not read", async () => {
    const { recordedFetch } = createRecordedFetch({
      baseContents: {
        ".behavvy.yml": () => Response.json({ message: "Forbidden by policy" }, { status: 403 }),
      },
    });
    const client = new GitHubScmClient({ token: "test-token-value", fetch: recordedFetch });

    await expect(client.getPullRequest({ repo: "example/app", prNumber: 42 })).rejects.toThrow(
      /Forbidden by policy/,
    );
  });

  it("reads the current head with a single request", async () => {
    const { recordedFetch, requests } = createRecordedFetch();
    const client = new GitHubScmClient({ token: "test-token-value", fetch: recordedFetch });

    expect(await client.getHeadSha({ repo: "example/app", prNumber: 42 })).toBe(
      "2222222222222222222222222222222222222222",
    );
    expect(requests.map(({ url }) => new URL(url).pathname)).toEqual([
      "/repos/example/app/pulls/42",
    ]);
  });

  it("normalizes a null PR body from GitHub API to an empty string", async () => {
    const { recordedFetch } = createRecordedFetch({ nullBody: true });
    const client = new GitHubScmClient({
      token: "test-token-value",
      fetch: recordedFetch,
    });

    const pr = await client.getPullRequest({ repo: "example/app", prNumber: 42 });
    expect(pr.pullRequest.body).toBe("");
  });

  it("propagates GitHub API errors when a PR cannot be fetched without calling commits or files", async () => {
    const { recordedFetch, requests } = createRecordedFetch({ statusCode: 404 });
    const client = new GitHubScmClient({
      token: "test-token-value",
      fetch: recordedFetch,
    });

    await expect(client.getPullRequest({ repo: "example/app", prNumber: 42 })).rejects.toThrow(
      /Not Found/i,
    );
    expect(requests).toHaveLength(1);
    expect(requests[0]?.url).toContain("/repos/example/app/pulls/42");
  });

  it("warns via onWarning when GitHub REST pagination returns fewer commits or files than the PR reports", async () => {
    const warnings: Array<string> = [];
    const { recordedFetch } = createRecordedFetch({ commits: 300, changedFiles: 3500 });
    const client = new GitHubScmClient({
      token: "test-token-value",
      fetch: recordedFetch,
      onWarning: (message) => warnings.push(message),
    });

    await client.getPullRequest({ repo: "example/app", prNumber: 42 });

    expect(warnings).toHaveLength(2);
    expect(warnings[0]).toContain("250");
    expect(warnings[0]).toContain("300");
    expect(warnings[1]).toContain("3000");
    expect(warnings[1]).toContain("3500");
  });

  it("keeps the returned part of a truncated head tree and warns", async () => {
    const warnings: Array<string> = [];
    const { recordedFetch } = createRecordedFetch({ tree: "truncated" });
    const client = new GitHubScmClient({
      token: "test-token-value",
      fetch: recordedFetch,
      onWarning: (message) => warnings.push(message),
    });

    const pr = await client.getPullRequest({ repo: "example/app", prNumber: 42 });

    expect(pr.headFiles).toEqual(["src/auth/cookie.ts", "src/auth/session.test.ts"]);
    expect(warnings).toEqual([expect.stringContaining("truncated")]);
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
      token: "test-token-value",
      fetch: async (input) => {
        urls.push(String(input));
        return new Response(JSON.stringify(payload), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      },
    });

    expect(await client.isPublicRepository("example/app")).toBe(expected);
    expect(urls).toEqual(["https://api.github.com/repos/example/app"]);
  });

  it("propagates GitHub API errors when the repository cannot be read", async () => {
    const client = new GitHubScmClient({
      token: "test-token-value",
      fetch: async () =>
        new Response(JSON.stringify({ message: "Not Found" }), {
          status: 404,
          headers: { "content-type": "application/json" },
        }),
    });

    await expect(client.isPublicRepository("example/app")).rejects.toThrow(/Not Found/);
  });

  it("still returns the PR without headFiles when the head tree cannot be listed", async () => {
    const warnings: Array<string> = [];
    const { recordedFetch } = createRecordedFetch({ tree: "unavailable" });
    const client = new GitHubScmClient({
      token: "test-token-value",
      fetch: recordedFetch,
      onWarning: (message) => warnings.push(message),
    });

    const pr = await client.getPullRequest({ repo: "example/app", prNumber: 42 });

    expect(pr.files).toHaveLength(4);
    expect(pr.headFiles).toBeUndefined();
    expect(warnings).toEqual([expect.stringContaining("Could not list the files")]);
  });
});
