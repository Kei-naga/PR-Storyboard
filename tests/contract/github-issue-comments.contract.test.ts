import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  GitHubIssueComments,
  STICKY_COMMENT_MARKER,
  upsertStickyComment,
} from "../../src/core/index.js";

const FIXTURES_DIR = path.resolve("tests/fixtures/github");

interface RecordedRequest {
  method: string;
  url: string;
  authHeader: string | null;
  body: unknown;
}

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

function createRecordedFetch() {
  const requests: Array<RecordedRequest> = [];
  const recordedFetch: typeof globalThis.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const headers = new Headers(init?.headers);
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    requests.push({ method, url, authHeader: headers.get("authorization"), body });
    const parsed = new URL(url);

    if (method === "GET" && parsed.pathname === "/repos/example/app/issues/42/comments") {
      const page = parsed.searchParams.get("page") ?? "1";
      const next = `<https://api.github.com/repos/example/app/issues/42/comments?per_page=100&page=2>; rel="next"`;
      return page === "1"
        ? json(
            JSON.parse(readFileSync(path.join(FIXTURES_DIR, "issue-comments-page-1.json"), "utf8")),
            200,
            { link: next },
          )
        : json(
            JSON.parse(readFileSync(path.join(FIXTURES_DIR, "issue-comments-page-2.json"), "utf8")),
          );
    }
    if (method === "POST" && parsed.pathname === "/repos/example/app/issues/42/comments") {
      return json(
        { id: 2001, user: { login: "github-actions[bot]", type: "Bot" }, ...(body as object) },
        201,
      );
    }
    if (method === "PATCH" && parsed.pathname === "/repos/example/app/issues/comments/1002") {
      return json({ id: 1002, user: { login: "github-actions[bot]" }, ...(body as object) });
    }
    return json({ message: "Not Found" }, 404);
  };
  return { requests, recordedFetch };
}

const ref = { repo: "example/app", prNumber: 42 };

describe("GitHubIssueComments contract", () => {
  it("lists every page of the conversation, tolerating deleted users and empty bodies", async () => {
    const { requests, recordedFetch } = createRecordedFetch();
    const comments = new GitHubIssueComments({ token: "test-token", fetch: recordedFetch });

    const listed = await comments.list(ref);

    expect(listed).toEqual([
      { id: 1001, body: "Looks interesting.", author: "octocat", trustedAuthor: false },
      {
        id: 1002,
        body: `${STICKY_COMMENT_MARKER}\n### Behavvy\n\nold body\n`,
        author: "github-actions[bot]",
        trustedAuthor: true,
      },
      { id: 1003, body: "", trustedAuthor: false },
    ]);
    expect(requests.map((request) => request.method)).toEqual(["GET", "GET"]);
    expect(requests.every((request) => request.authHeader === "token test-token")).toBe(true);
  });

  it("updates the sticky comment in place through PATCH, and creates through POST", async () => {
    const { requests, recordedFetch } = createRecordedFetch();
    const comments = new GitHubIssueComments({ token: "test-token", fetch: recordedFetch });
    const body = `${STICKY_COMMENT_MARKER}\nnew body\n`;

    const result = await upsertStickyComment(comments, ref, body, {
      author: "github-actions[bot]",
    });
    const created = await comments.create(ref, "hello");

    expect(result).toEqual({ action: "updated", commentId: 1002 });
    expect(created).toEqual({
      id: 2001,
      body: "hello",
      author: "github-actions[bot]",
      trustedAuthor: true,
    });
    const writes = requests.filter((request) => request.method !== "GET");
    expect(writes).toEqual([
      {
        method: "PATCH",
        url: "https://api.github.com/repos/example/app/issues/comments/1002",
        authHeader: "token test-token",
        body: { body },
      },
      {
        method: "POST",
        url: "https://api.github.com/repos/example/app/issues/42/comments",
        authHeader: "token test-token",
        body: { body: "hello" },
      },
    ]);
  });

  it.each([
    ["User", "OWNER", true],
    ["User", "MEMBER", true],
    ["User", "COLLABORATOR", true],
    ["User", "CONTRIBUTOR", false],
    ["User", "FIRST_TIME_CONTRIBUTOR", false],
    ["User", "NONE", false],
    ["Bot", "NONE", true],
  ])("says whether the repository trusts a %s that is %s", async (type, association, trusted) => {
    const comments = new GitHubIssueComments({
      token: "test-token",
      fetch: async () =>
        json([{ id: 1, body: "x", user: { login: "a", type }, author_association: association }]),
    });

    expect((await comments.list(ref)).map((comment) => comment.trustedAuthor)).toEqual([trusted]);
  });

  it("tells the user of the token, and no user for an installation token", async () => {
    const answering = (response: () => Response) =>
      new GitHubIssueComments({ token: "test-token", fetch: async () => response() });

    expect(await answering(() => json({ login: "octocat" })).currentUser()).toBe("octocat");
    expect(
      await answering(() =>
        json({ message: "Resource not accessible by integration" }, 403),
      ).currentUser(),
    ).toBeUndefined();
    for (const [message, status] of [
      ["Bad credentials", 401],
      ["API rate limit exceeded for user ID 1.", 403],
      ["Resource protected by organization SAML enforcement.", 403],
    ] as const) {
      await expect(answering(() => json({ message }, status)).currentUser()).rejects.toThrow(
        message,
      );
    }
  });

  it.each([
    ["a pull request number of 0", (c: GitHubIssueComments) => c.list({ ...ref, prNumber: 0 })],
    [
      "a negative pull request number",
      (c: GitHubIssueComments) => c.create({ ...ref, prNumber: -1 }, "x"),
    ],
    ["a fractional comment id", (c: GitHubIssueComments) => c.update(ref, 1.5, "x")],
  ])("refuses %s before calling GitHub", async (_name, call) => {
    const { requests, recordedFetch } = createRecordedFetch();
    const comments = new GitHubIssueComments({ token: "test-token", fetch: recordedFetch });

    await expect(call(comments)).rejects.toThrow(RangeError);
    expect(requests).toEqual([]);
  });

  it("surfaces GitHub's errors", async () => {
    const { recordedFetch } = createRecordedFetch();
    const comments = new GitHubIssueComments({ token: "test-token", fetch: recordedFetch });

    await expect(comments.list({ repo: "example/missing", prNumber: 1 })).rejects.toThrow(
      /Not Found/,
    );
  });
});
