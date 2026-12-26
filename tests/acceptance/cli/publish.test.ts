import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runCli } from "../../../src/cli/index.js";
import { STICKY_COMMENT_MARKER } from "../../../src/core/index.js";
import { buildPr } from "../../support/builders/index.js";
import { InMemoryIssueComments } from "../../support/fakes/index.js";
import { createTestWorld } from "../../support/world.js";

const tempDirs: Array<string> = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function git(cwd: string, ...args: Array<string>): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

/**
 * Turns `workDir` into a clone with one commit and returns its bare `origin`. The clone names
 * `originUrl` as its origin and reaches the bare repository through an insteadOf rewrite.
 */
function addOrigin(workDir: string, originUrl = "https://github.com/example/app.git"): string {
  const origin = mkdtempSync(path.join(os.tmpdir(), "pr-storyboard-publish-origin-"));
  tempDirs.push(origin);
  git(origin, "init", "--quiet", "--bare");
  git(workDir, "init", "--quiet");
  git(workDir, "config", "user.name", "Test");
  git(workDir, "config", "user.email", "test@example.com");
  git(workDir, "config", "commit.gpgsign", "false");
  git(workDir, "commit", "--quiet", "--allow-empty", "-m", "Start");
  git(workDir, "remote", "add", "origin", originUrl);
  git(workDir, "config", `url.${origin}.insteadOf`, originUrl);
  return origin;
}

const BOARD_URL = "https://example.github.io/App/changes/111aaa..222bbb/";

async function setup() {
  const workDir = mkdtempSync(path.join(os.tmpdir(), "pr-storyboard-publish-cli-"));
  tempDirs.push(workDir);
  const world = createTestWorld({ initialTime: "2026-12-20T00:00:00.000Z" });
  world.scm.register(
    buildPr()
      .withRepo("Example/App")
      .withNumber(83)
      .withTitle("Publish boards <script>alert(1)</script> @octocat")
      .withShas("111aaa", "222bbb")
      .build(),
  );
  const comments = new InMemoryIssueComments();
  const run = async (args: ReadonlyArray<string>) => {
    const out: Array<string> = [];
    const err: Array<string> = [];
    const code = await runCli(args, {
      scm: world.scm,
      clock: world.clock,
      cwd: workDir,
      createIssueComments: () => comments,
      stdout: (line) => out.push(line),
      stderr: (line) => err.push(line),
      detectRepo: () => undefined,
    });
    return { code, stdout: out.join("\n"), stderr: err.join("\n") };
  };

  const collected = await run(["collect", "--pr", "83", "--repo", "Example/App", "--out", "sb"]);
  const analyzed = await run(["analyze", JSON.parse(collected.stdout).outputPath]);
  const rendered = await run([
    "render",
    "--facts",
    JSON.parse(analyzed.stdout).outputPath,
    "--mode",
    "facts-only",
    "--out",
    "sb",
  ]);
  expect(rendered.code).toBe(0);
  const boardPath: string = JSON.parse(rendered.stdout).boardPath;
  return { workDir, run, comments, boardPath, scm: world.scm };
}

/** Runs every command that writes text for readers and checks the language of each output. */
async function expectLanguage(
  world: Pick<Awaited<ReturnType<typeof setup>>, "workDir" | "run" | "comments" | "boardPath">,
  args: ReadonlyArray<string>,
  expected: string,
): Promise<void> {
  const { workDir, run, comments, boardPath } = world;
  const facts = path.join(path.dirname(boardPath), "facts.json");
  const board = ["--board", boardPath];

  const results = [
    await run(["render", "--facts", facts, "--out", "again", ...args]),
    await run(["publish", ...board, "--target", "github-pages", "--site-dir", "site", ...args]),
    await run(["publish", ...board, "--target", "actions-artifact", "--out", "artifact", ...args]),
    await run(["comment", ...board, ...args]),
  ];

  expect(results.map((result) => result.stderr)).toEqual(["", "", "", ""]);
  const htmlPaths = [
    JSON.parse(results[0]?.stdout ?? "").htmlPath,
    path.join(workDir, "site", "changes", "111aaa..222bbb", "index.html"),
    path.join(workDir, "artifact", "index.html"),
  ];
  for (const htmlPath of htmlPaths) {
    expect(readFileSync(htmlPath, "utf8")).toContain(`<html lang="${expected}"`);
  }
  const body = comments.comments({ repo: "Example/App", prNumber: 83 })[0]?.body;
  expect(body).toContain(expected === "ja" ? "縮退版" : "Degraded board");
}

describe("behavvy publish and comment", () => {
  it("publishes the board to a Pages checkout and an artifact directory, rendered from board.json", async () => {
    const { workDir, run, boardPath } = await setup();

    const pages = await run([
      "publish",
      "--board",
      boardPath,
      "--target",
      "github-pages",
      "--site-dir",
      "site",
      "--base-url",
      "https://example.github.io/App/",
      "--lang",
      "en",
    ]);
    const artifact = await run([
      "publish",
      "--board",
      boardPath,
      "--target",
      "actions-artifact",
      "--out",
      "artifact",
    ]);

    expect(pages.code).toBe(0);
    expect(JSON.parse(pages.stdout).url).toBe(BOARD_URL);
    const pagesHtml = readFileSync(
      path.join(workDir, "site", "changes", "111aaa..222bbb", "index.html"),
      "utf8",
    );
    expect(pagesHtml).toContain("<!DOCTYPE html>");
    expect(pagesHtml).toContain('lang="en"');
    expect(pagesHtml).not.toContain("<script>alert(1)</script>");
    expect(
      readFileSync(path.join(workDir, "site", "changes", "111aaa..222bbb", "board.json"), "utf8"),
    ).toBe(readFileSync(boardPath, "utf8"));
    expect(pagesHtml).toContain('href="../../pr-83/"');
    expect(readFileSync(path.join(workDir, "site", "pr-83", "index.html"), "utf8")).toContain(
      "../changes/111aaa..222bbb/",
    );
    expect(artifact.code).toBe(0);
    expect(JSON.parse(artifact.stdout).target).toBe("actions-artifact");
    expect(readFileSync(path.join(workDir, "artifact", "index.html"), "utf8")).toContain(
      'lang="en"',
    );
  });

  it.each([
    ["English by default", undefined, [], "en"],
    ["the language .behavvy.yml names", "language: ja\n", [], "ja"],
    ["the language --lang names over the config", "language: ja\n", ["--lang", "en"], "en"],
  ])("renders, publishes and comments in %s", async (_name, config, langArgs, expected) => {
    const { workDir, run, comments, boardPath } = await setup();
    if (config !== undefined) writeFileSync(path.join(workDir, ".behavvy.yml"), config);

    await expectLanguage({ workDir, run, comments, boardPath }, langArgs, expected);
  });

  it("reads the language from the file --config names", async () => {
    const { workDir, run, comments, boardPath } = await setup();
    writeFileSync(path.join(workDir, "other.yml"), "language: ja\n");

    await expectLanguage({ workDir, run, comments, boardPath }, ["--config", "other.yml"], "ja");
  });

  it("writes nothing for readers when the config is invalid", async () => {
    const { workDir, run, comments, boardPath } = await setup();
    const facts = path.join(path.dirname(boardPath), "facts.json");
    const board = ["--board", boardPath];
    writeFileSync(path.join(workDir, ".behavvy.yml"), "language: EN\n");

    const results = [
      await run(["render", "--facts", facts, "--out", "again"]),
      await run(["publish", ...board, "--target", "github-pages", "--site-dir", "site"]),
      await run(["publish", ...board, "--target", "actions-artifact", "--out", "artifact"]),
      await run(["comment", ...board]),
    ];

    for (const result of results) {
      expect(result.code).toBe(1);
      expect(result.stderr.trim()).toBe(
        'Invalid config .behavvy.yml: language: expected "ja" or "en"',
      );
    }
    for (const dir of ["again", "site", "artifact"]) {
      expect(existsSync(path.join(workDir, dir))).toBe(false);
    }
    expect(comments.comments({ repo: "Example/App", prNumber: 83 })).toEqual([]);
  });

  it.each([
    [["--target", "github-pages"], /--site-dir/],
    [["--target", "actions-artifact"], /--out/],
    [["--target", "gist"], /Unsupported --target "gist"/],
    [["--target", "github-pages", "--site-dir", "s", "--base-url", "http://x.example/"], /https/],
  ])("refuses publish %j", async (args, message) => {
    const { run, boardPath } = await setup();

    const result = await run(["publish", "--board", boardPath, ...args]);

    expect(result.code).toBe(1);
    expect(result.stderr).toMatch(message);
  });

  const push = ["--target", "github-pages", "--push"];
  const allow = "publish:\n  allow_private_pages: true\n";

  it.each([
    ["is not public", false],
    ["cannot be checked", new Error("rate limited")],
  ])(
    "pushes nothing to Pages when the repository %s, unless the config allows it",
    async (_name, answer) => {
      const { workDir, run, boardPath, scm } = await setup();
      const origin = addOrigin(workDir);
      scm.publicAnswer = answer;

      const refused = await run(["publish", "--board", boardPath, ...push]);

      expect(refused.code).toBe(1);
      expect(refused.stderr).toContain("Example/App");
      expect(refused.stderr).toContain("publish.allow_private_pages");
      expect(git(origin, "for-each-ref").trim()).toBe("");

      writeFileSync(path.join(workDir, ".behavvy.yml"), allow);
      const allowed = await run(["publish", "--board", boardPath, ...push]);

      expect(allowed.code).toBe(0);
      expect(git(origin, "for-each-ref")).toContain("refs/heads/gh-pages");
    },
  );

  it("pushes the board of a public repository to Pages without any config", async () => {
    const { workDir, run, boardPath } = await setup();
    const origin = addOrigin(workDir);

    const pushed = await run(["publish", "--board", boardPath, ...push]);

    expect(pushed.code).toBe(0);
    expect(JSON.parse(pushed.stdout).url).toBe(BOARD_URL);
    expect(git(origin, "for-each-ref")).toContain("refs/heads/gh-pages");
  });

  const fork = "git@github.com:someone/fork.git";

  it.each([
    ["origin is a fork", fork, [], [], "someone/fork"],
    ["origin is outside GitHub", "https://git.example/example/app.git", [], [], "outside GitHub"],
    ["origin pushes to a fork", undefined, [["origin", fork]], [], "someone/fork"],
    [
      "origin also pushes to a fork",
      undefined,
      [
        ["origin", "https://github.com/example/app.git"],
        ["origin", fork],
      ],
      [],
      "someone/fork",
    ],
    ["--remote names a fork", undefined, [["other", fork]], ["--remote", "other"], "someone/fork"],
    ["--remote names no remote", undefined, [], ["--remote", "missing"], "nowhere"],
  ])("pushes nothing when %s", async (_name, originUrl, pushUrls, args, named) => {
    const { workDir, run, boardPath } = await setup();
    const origin = addOrigin(workDir, originUrl);
    git(workDir, "remote", "add", "other", "https://github.com/example/app.git");
    // Every URL reaches the bare repository, so only the check can keep the board out of it.
    git(workDir, "config", "--add", `url.${origin}.insteadOf`, fork);
    git(
      workDir,
      "config",
      "--add",
      `url.${origin}.insteadOf`,
      "https://github.com/example/app.git",
    );
    for (const [remote, url] of pushUrls) {
      git(workDir, "config", "--add", `remote.${remote}.pushurl`, url ?? "");
    }
    // The permission for private Pages does not cover another repository.
    writeFileSync(path.join(workDir, ".behavvy.yml"), allow);

    const refused = await run(["publish", "--board", boardPath, ...push, ...args]);

    expect(refused.code).toBe(1);
    expect(refused.stderr).toContain(named);
    expect(refused.stderr).toContain("Example/App");
    expect(git(origin, "for-each-ref").trim()).toBe("");
  });

  it("checks the remote --remote names, not origin", async () => {
    const { workDir, run, boardPath } = await setup();
    const origin = addOrigin(workDir, fork);
    const upstream = "git@github.com:example/app.git";
    git(workDir, "remote", "add", "upstream", upstream);
    git(workDir, "config", "--add", `url.${origin}.insteadOf`, upstream);

    const pushed = await run(["publish", "--board", boardPath, ...push, "--remote", "upstream"]);

    expect(pushed.stderr).toBe("");
    expect(pushed.code).toBe(0);
    expect(git(origin, "for-each-ref")).toContain("refs/heads/gh-pages");
  });

  it("reads the permission from the file --config names", async () => {
    const { workDir, run, boardPath, scm } = await setup();
    const origin = addOrigin(workDir);
    scm.publicAnswer = false;
    writeFileSync(path.join(workDir, "other.yml"), allow);

    const pushed = await run(["publish", "--board", boardPath, ...push, "--config", "other.yml"]);

    expect(pushed.code).toBe(0);
    expect(git(origin, "for-each-ref")).toContain("refs/heads/gh-pages");
  });

  it("keeps one sticky comment on the pull request and overwrites it on the next push", async () => {
    const { run, comments, boardPath } = await setup();
    const ref = { repo: "Example/App", prNumber: 83 };

    const first = await run([
      "comment",
      "--board",
      boardPath,
      "--board-url",
      BOARD_URL,
      "--author",
      "github-actions[bot]",
    ]);
    const second = await run([
      "comment",
      "--board",
      boardPath,
      "--artifact-url",
      "https://github.com/Example/App/actions/runs/1/artifacts/2",
      "--author",
      "github-actions[bot]",
      "--lang",
      "en",
    ]);

    expect(JSON.parse(first.stdout).action).toBe("created");
    expect(JSON.parse(second.stdout).action).toBe("updated");
    const thread = comments.comments(ref);
    expect(thread).toHaveLength(1);
    const body = thread[0]?.body ?? "";
    expect(body.startsWith(STICKY_COMMENT_MARKER)).toBe(true);
    expect(body).toContain("Degraded board");
    expect(body).toContain("`222bbb`");
    expect(body).toContain("(https://github.com/Example/App/actions/runs/1/artifacts/2)");
    expect(body).not.toContain("changes/");
  });

  it("writes nothing to GitHub once the head of the pull request has moved", async () => {
    const { workDir, run, comments, boardPath, scm } = await setup();
    const origin = addOrigin(workDir);
    scm.register(
      buildPr().withRepo("Example/App").withNumber(83).withShas("111aaa", "333ccc").build(),
    );

    const results = [
      await run(["publish", "--board", boardPath, ...push]),
      await run(["comment", "--board", boardPath]),
    ];

    for (const result of results) {
      expect(result.code).toBe(1);
      expect(result.stdout).toBe("");
      expect(result.stderr).toContain("Example/App#83");
      expect(result.stderr).toContain("222bbb");
      expect(result.stderr).toContain("333ccc");
      expect(result.stderr).toContain("Make the board again");
    }
    expect(git(origin, "for-each-ref").trim()).toBe("");
    expect(comments.comments({ repo: "Example/App", prNumber: 83 })).toEqual([]);
  });

  it("still lays out files that do not go to GitHub once the head has moved", async () => {
    const { run, boardPath, scm } = await setup();
    scm.register(
      buildPr().withRepo("Example/App").withNumber(83).withShas("111aaa", "333ccc").build(),
    );
    const publish = ["publish", "--board", boardPath, "--target"];

    const results = [
      await run([...publish, "github-pages", "--site-dir", "site"]),
      await run([...publish, "actions-artifact", "--out", "artifact"]),
    ];

    expect(results.map(({ code, stderr }) => ({ code, stderr }))).toEqual([
      { code: 0, stderr: "" },
      { code: 0, stderr: "" },
    ]);
  });

  it("comments past a marked comment by someone the repository does not trust", async () => {
    const { run, comments, boardPath } = await setup();
    const ref = { repo: "Example/App", prNumber: 83 };
    const planted = comments.seed(ref, {
      body: `${STICKY_COMMENT_MARKER}\nplanted\n`,
      author: "stranger",
      trustedAuthor: false,
    });

    const result = await run(["comment", "--board", boardPath]);

    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout).action).toBe("created");
    expect(comments.comments(ref)).toHaveLength(2);
    expect(comments.comments(ref)[0]).toEqual(planted);
  });

  it("refuses comment without a board", async () => {
    const { run } = await setup();

    const result = await run(["comment"]);

    expect(result.code).toBe(1);
    expect(result.stderr).toContain("--board");
  });
});
