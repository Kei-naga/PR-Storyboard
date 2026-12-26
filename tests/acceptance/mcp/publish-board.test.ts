import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { parseStoryboardConfig, STICKY_COMMENT_MARKER } from "../../../src/core/index.js";
import { createStoryboardMcpServer } from "../../../src/mcp/index.js";
import { buildPr } from "../../support/builders/index.js";
import { InMemoryIssueComments } from "../../support/fakes/in-memory-issue-comments.js";
import { createTestWorld } from "../../support/world.js";

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function git(cwd: string, ...args: Array<string>): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

/**
 * A bare `origin` and a clone of it with one source commit on `main`. The clone names
 * `originUrl` as its origin and reaches the bare repository through an insteadOf rewrite.
 */
function repos(originUrl: string): { origin: string; clone: string } {
  const root = mkdtempSync(path.join(os.tmpdir(), "pr-storyboard-mcp-publish-"));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const origin = path.join(root, "origin.git");
  const clone = path.join(root, "clone");
  git(root, "init", "--quiet", "--bare", "--initial-branch=main", origin);
  git(root, "clone", "--quiet", origin, clone);
  for (const [key, value] of [
    ["user.name", "Test"],
    ["user.email", "test@example.com"],
    ["commit.gpgsign", "false"],
  ] as const) {
    git(clone, "config", key, value);
  }
  writeFileSync(path.join(clone, "app.ts"), "export {};\n");
  git(clone, "add", ".");
  git(clone, "commit", "--quiet", "-m", "Start");
  git(clone, "push", "--quiet", "origin", "HEAD:refs/heads/main");
  git(clone, "remote", "set-url", "origin", originUrl);
  git(clone, "config", `url.${origin}.insteadOf`, originUrl);
  return { origin, clone };
}

function setup(options: {
  publish: boolean;
  originUrl?: string;
  pushUrls?: Array<string>;
  config?: string;
}) {
  const world = createTestWorld({ initialTime: "2026-12-20T10:00:00.000Z" });
  world.scm.register(
    buildPr()
      .withRepo("Example/App")
      .withNumber(42)
      .withShas("aaa1111", "bbb2222")
      .withFiles([{ path: "src/a.ts", status: "modified", additions: 1, deletions: 0 }])
      .build(),
  );
  const { origin, clone } = repos(options.originUrl ?? "https://github.com/example/app.git");
  for (const pushUrl of options.pushUrls ?? []) {
    git(clone, "config", "--add", "remote.origin.pushurl", pushUrl);
  }
  const comments = new InMemoryIssueComments("me");
  const server = createStoryboardMcpServer({
    scm: world.scm,
    boardStore: world.boardStore,
    clock: world.clock,
    defaultRepo: "Example/App",
    ...(options.config !== undefined ? { config: parseStoryboardConfig(options.config) } : {}),
    ...(options.publish ? { publish: { repoDir: clone, comments } } : {}),
  });
  return { world, origin, clone, comments, server };
}

async function connect(server: ReturnType<typeof createStoryboardMcpServer>): Promise<Client> {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: "test-mcp-client", version: "1.0.0" });
  await client.connect(clientTransport);
  cleanups.push(async () => {
    await client.close();
    await server.close();
  });
  return client;
}

function textOf(result: unknown): string {
  const first = (result as { content?: Array<{ type: string; text?: string }> }).content?.[0];
  if (first?.type !== "text" || typeof first.text !== "string") {
    throw new Error("Expected text content in MCP tool result");
  }
  return first.text;
}

const REF = { repo: "Example/App", prNumber: 42 };
const CHANGE = "Example/App#42@aaa1111..bbb2222";
const SAVED = { repo: "Example/App", baseSha: "aaa1111", sha: "bbb2222" };
const BOARD_URL = "https://example.github.io/App/changes/aaa1111..bbb2222/";

describe("publish_board", () => {
  it("is offered only when the server is given a way to publish, and declares that it writes outside", async () => {
    const without = await connect(setup({ publish: false }).server);
    expect((await without.listTools()).tools.map((tool) => tool.name)).not.toContain(
      "publish_board",
    );

    const withPublish = await connect(setup({ publish: true }).server);
    const tool = (await withPublish.listTools()).tools.find(
      (entry) => entry.name === "publish_board",
    );
    expect(tool?.annotations).toMatchObject({ readOnlyHint: false, openWorldHint: true });
  });

  it("pushes the saved board to Pages and points one sticky comment at it", async () => {
    const { origin, comments, server } = setup({ publish: true });
    const client = await connect(server);
    const rendered = await client.callTool({
      name: "render_board",
      arguments: { change: CHANGE, narrative: null },
    });
    expect(rendered.isError).not.toBe(true);

    const first = await client.callTool({ name: "publish_board", arguments: { change: CHANGE } });

    expect(first.isError).not.toBe(true);
    const payload = JSON.parse(textOf(first));
    expect(payload).toMatchObject({
      repo: "Example/App",
      pr: 42,
      headSha: "bbb2222",
      url: BOARD_URL,
      comment: { action: "created" },
    });
    expect(payload.pagesCommit).toMatch(/^[0-9a-f]{40}$/);
    expect(git(origin, "rev-parse", "refs/heads/gh-pages").trim()).toBe(payload.pagesCommit);
    const published = git(origin, "ls-tree", "-r", "--name-only", "gh-pages").split("\n");
    expect(published).toEqual(
      expect.arrayContaining([
        "changes/aaa1111..bbb2222/index.html",
        "changes/aaa1111..bbb2222/board.json",
        "pr-42/index.html",
      ]),
    );
    const thread = comments.comments(REF);
    expect(thread).toHaveLength(1);
    expect(thread[0]?.body.startsWith(STICKY_COMMENT_MARKER)).toBe(true);
    expect(thread[0]?.body).toContain(`(${BOARD_URL})`);

    const again = JSON.parse(
      textOf(await client.callTool({ name: "publish_board", arguments: { change: CHANGE } })),
    );
    expect(again.pagesCommit).toBeUndefined();
    expect(again.comment).toEqual({ action: "unchanged", commentId: thread[0]?.id });
    expect(git(origin, "rev-parse", "refs/heads/gh-pages").trim()).toBe(payload.pagesCommit);
    expect(comments.comments(REF)).toHaveLength(1);
  });

  it.each([
    ["English by default", undefined, "en", "Degraded board"],
    ["the language the config names", "language: ja\n", "ja", "縮退版"],
  ])("writes the board and the comment in %s", async (_name, config, lang, commentText) => {
    const { origin, comments, server, world } = setup({
      publish: true,
      ...(config !== undefined ? { config } : {}),
    });
    const client = await connect(server);

    await client.callTool({ name: "render_board", arguments: { change: CHANGE, narrative: null } });
    await client.callTool({ name: "publish_board", arguments: { change: CHANGE } });

    const saved = await world.boardStore.loadBoardHtml(SAVED);
    expect(saved).toContain(`<html lang="${lang}"`);
    const page = git(origin, "show", "gh-pages:changes/aaa1111..bbb2222/index.html");
    expect(page).toContain(`<html lang="${lang}"`);
    expect(page).toContain('href="../../pr-42/"');
    expect(saved).not.toContain("pr-42/");
    expect(comments.comments(REF)[0]?.body).toContain(commentText);
  });

  it("publishes past a marked comment by someone the repository does not trust", async () => {
    const { comments, server } = setup({ publish: true });
    const planted = comments.seed(REF, {
      body: `${STICKY_COMMENT_MARKER}\nplanted\n`,
      author: "stranger",
      trustedAuthor: false,
    });
    const client = await connect(server);
    await client.callTool({ name: "render_board", arguments: { change: CHANGE, narrative: null } });

    const result = await client.callTool({ name: "publish_board", arguments: { change: CHANGE } });

    expect(result.isError).not.toBe(true);
    expect(JSON.parse(textOf(result)).comment.action).toBe("created");
    expect(comments.comments(REF)).toHaveLength(2);
    expect(comments.comments(REF)[0]).toEqual(planted);
  });

  it("publishes nothing once the head has moved", async () => {
    const { world, origin, comments, server } = setup({ publish: true });
    const client = await connect(server);
    await client.callTool({ name: "render_board", arguments: { change: CHANGE, narrative: null } });
    world.scm.register(
      buildPr()
        .withRepo("Example/App")
        .withNumber(42)
        .withShas("aaa1111", "ccc3333")
        .withFiles([{ path: "src/a.ts", status: "modified", additions: 2, deletions: 0 }])
        .build(),
    );

    const result = await client.callTool({ name: "publish_board", arguments: { change: CHANGE } });

    expect(result.isError).toBe(true);
    const error = JSON.parse(textOf(result));
    expect(error.error).toBe("CHANGE_MOVED");
    expect(error.message).toContain("start_board");
    expect(git(origin, "ls-remote", "--heads", origin, "gh-pages").trim()).toBe("");
    expect(comments.comments(REF)).toEqual([]);
  });

  it("publishes nothing when no board of the change was saved", async () => {
    const { origin, comments, server } = setup({ publish: true });
    const client = await connect(server);

    const result = await client.callTool({ name: "publish_board", arguments: { change: CHANGE } });

    expect(result.isError).toBe(true);
    const error = JSON.parse(textOf(result));
    expect(error.error).toBe("BOARD_NOT_FOUND");
    expect(error.message).toContain("render_board");
    expect(git(origin, "ls-remote", "--heads", origin, "gh-pages").trim()).toBe("");
    expect(comments.comments(REF)).toEqual([]);
  });

  it("publishes nothing when the saved board starts from another base", async () => {
    const { world, origin, comments, server } = setup({ publish: true });
    const client = await connect(server);
    await client.callTool({
      name: "render_board",
      arguments: { change: CHANGE, narrative: null },
    });
    const saved = await world.boardStore.loadBoard(SAVED);
    if (saved === null) throw new Error("render_board saved no board");
    saved.facts.change.baseSha = "ddd4444";
    await world.boardStore.saveBoard(SAVED, saved, "");

    const result = await client.callTool({ name: "publish_board", arguments: { change: CHANGE } });

    expect(result.isError).toBe(true);
    expect(JSON.parse(textOf(result)).error).toBe("BOARD_MISMATCH");
    expect(git(origin, "ls-remote", "--heads", origin, "gh-pages").trim()).toBe("");
    expect(comments.comments(REF)).toEqual([]);
  });

  it.each([
    ["whose origin is a fork", { originUrl: "git@github.com:someone/fork.git" }],
    ["that pushes to a fork", { pushUrls: ["git@github.com:someone/fork.git"] }],
    [
      "that also pushes to a fork",
      { pushUrls: ["https://github.com/example/app.git", "git@github.com:someone/fork.git"] },
    ],
  ])("publishes nothing from a clone %s", async (_name, remote) => {
    const { origin, comments, server } = setup({ publish: true, ...remote });
    const client = await connect(server);
    await client.callTool({ name: "render_board", arguments: { change: CHANGE, narrative: null } });

    const result = await client.callTool({ name: "publish_board", arguments: { change: CHANGE } });

    expect(result.isError).toBe(true);
    const error = JSON.parse(textOf(result));
    expect(error.error).toBe("REPOSITORY_MISMATCH");
    expect(error.message).toContain("someone/fork");
    expect(git(origin, "ls-remote", "--heads", origin, "gh-pages").trim()).toBe("");
    expect(comments.comments(REF)).toEqual([]);
  });

  it.each([
    ["is not public", false, {}, "REPOSITORY_NOT_PUBLIC"],
    [
      "is not public and the config says no",
      false,
      { config: "publish:\n  allow_private_pages: false\n" },
      "REPOSITORY_NOT_PUBLIC",
    ],
    ["cannot be checked", new Error("rate limited"), {}, "VISIBILITY_UNKNOWN"],
  ])(
    "writes neither Pages nor a comment when the repository %s",
    async (_name, answer, options, code) => {
      const { world, origin, comments, server } = setup({ publish: true, ...options });
      world.scm.publicAnswer = answer;
      const client = await connect(server);
      await client.callTool({
        name: "render_board",
        arguments: { change: CHANGE, narrative: null },
      });

      const result = await client.callTool({
        name: "publish_board",
        arguments: { change: CHANGE },
      });

      expect(result.isError).toBe(true);
      const error = JSON.parse(textOf(result));
      expect(error.error).toBe(code);
      expect(error.message).toContain("Example/App");
      expect(error.message).toContain("publish.allow_private_pages");
      if (answer instanceof Error) expect(error.message).toContain(answer.message);
      expect(git(origin, "ls-remote", "--heads", origin, "gh-pages").trim()).toBe("");
      expect(comments.comments(REF)).toEqual([]);
    },
  );

  it.each([
    ["is not public", false],
    ["cannot be checked", new Error("rate limited")],
  ])("publishes when the config allows it and the repository %s", async (_name, answer) => {
    const { world, origin, comments, server } = setup({
      publish: true,
      config: "publish:\n  allow_private_pages: true\n",
    });
    world.scm.publicAnswer = answer;
    const client = await connect(server);
    await client.callTool({ name: "render_board", arguments: { change: CHANGE, narrative: null } });

    const result = await client.callTool({ name: "publish_board", arguments: { change: CHANGE } });

    expect(result.isError).not.toBe(true);
    expect(git(origin, "ls-remote", "--heads", origin, "gh-pages").trim()).not.toBe("");
    expect(comments.comments(REF)).toHaveLength(1);
  });

  it.each([
    ["describes another pull request", { number: 7, title: "Another", body: "" }],
    ["was made without a pull request", undefined],
  ])("asks for a new board when the saved one %s", async (_name, pullRequest) => {
    const { world, origin, comments, server } = setup({ publish: true });
    const client = await connect(server);
    await client.callTool({ name: "render_board", arguments: { change: CHANGE, narrative: null } });
    const saved = await world.boardStore.loadBoard(SAVED);
    if (saved === null) throw new Error("render_board saved no board");
    const { pullRequest: _, ...change } = saved.facts.change;
    saved.facts.change = pullRequest === undefined ? change : { ...change, pullRequest };
    await world.boardStore.saveBoard(SAVED, saved, "");

    const result = await client.callTool({ name: "publish_board", arguments: { change: CHANGE } });

    expect(result.isError).toBe(true);
    const error = JSON.parse(textOf(result));
    expect(error.error).toBe("BOARD_MISMATCH");
    expect(error.message).toContain("render_board");
    expect(git(origin, "ls-remote", "--heads", origin, "gh-pages").trim()).toBe("");
    expect(comments.comments({ ...REF, prNumber: 7 })).toEqual([]);
    expect(comments.comments(REF)).toEqual([]);
  });
});
