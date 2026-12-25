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
 * Turns `workDir` into a repository with one commit whose origin is named `url`, and returns the
 * bare repository that an insteadOf rewrite reaches under that name.
 */
function addOrigin(workDir: string, url = "https://github.com/example/app.git"): string {
  const origin = mkdtempSync(path.join(os.tmpdir(), "pr-storyboard-publish-origin-"));
  tempDirs.push(origin);
  git(origin, "init", "--quiet", "--bare");
  git(workDir, "init", "--quiet");
  git(workDir, "config", "user.name", "Test");
  git(workDir, "config", "user.email", "test@example.com");
  git(workDir, "config", "commit.gpgsign", "false");
  git(workDir, "commit", "--quiet", "--allow-empty", "-m", "Start");
  git(workDir, "remote", "add", "origin", url);
  git(workDir, "config", `url.${origin}.insteadOf`, url);
  return origin;
}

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
    path.join(workDir, "site", "pr-83", "index.html"),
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
    expect(JSON.parse(pages.stdout).url).toBe("https://example.github.io/App/pr-83/");
    const pagesHtml = readFileSync(path.join(workDir, "site", "pr-83", "index.html"), "utf8");
    expect(pagesHtml).toContain("<!DOCTYPE html>");
    expect(pagesHtml).toContain('lang="en"');
    expect(pagesHtml).not.toContain("<script>alert(1)</script>");
    expect(readFileSync(path.join(workDir, "site", "pr-83", "board.json"), "utf8")).toBe(
      readFileSync(boardPath, "utf8"),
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
      expect(result.stderr).toContain("language");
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
    expect(JSON.parse(pushed.stdout).url).toBe("https://example.github.io/App/pr-83/");
    expect(git(origin, "for-each-ref")).toContain("refs/heads/gh-pages");
  });

  const fork = "git@github.com:someone/fork.git";

  it.each([
    ["whose origin is a fork", fork, [], []],
    ["whose origin is outside GitHub", "https://git.example.com/example/app.git", [], []],
    ["that also pushes to a fork", undefined, ["https://github.com/example/app.git", fork], []],
    ["when --remote names a fork", undefined, [], ["--remote", "fork"]],
    ["when --remote names no remote", undefined, [], ["--remote", "missing"]],
  ])("pushes nothing to Pages from a clone %s", async (_name, originUrl, pushUrls, args) => {
    const { workDir, run, boardPath } = await setup();
    const origin = addOrigin(workDir, originUrl);
    git(workDir, "remote", "add", "fork", fork);
    git(workDir, "config", "--add", `url.${origin}.insteadOf`, fork);
    for (const url of pushUrls) git(workDir, "config", "--add", "remote.origin.pushurl", url);

    const refused = await run(["publish", "--board", boardPath, ...push, ...args]);

    expect(refused.code).toBe(1);
    expect(refused.stdout).toBe("");
    expect(refused.stderr).toContain("not only Example/App");
    expect(git(origin, "for-each-ref").trim()).toBe("");
  });

  it("pushes to the remote --remote names, whatever origin is", async () => {
    const { workDir, run, boardPath } = await setup();
    addOrigin(workDir, fork);
    const upstream = mkdtempSync(path.join(os.tmpdir(), "pr-storyboard-publish-upstream-"));
    tempDirs.push(upstream);
    git(upstream, "init", "--quiet", "--bare");
    const url = "git@github.com:Example/App.git";
    git(workDir, "remote", "add", "upstream", url);
    git(workDir, "config", `url.${upstream}.insteadOf`, url);

    const pushed = await run(["publish", "--board", boardPath, ...push, "--remote", "upstream"]);

    expect(pushed.stderr).toBe("");
    expect(pushed.code).toBe(0);
    expect(git(upstream, "for-each-ref")).toContain("refs/heads/gh-pages");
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
      "https://example.github.io/App/pr-83/",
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
    expect(body).not.toContain("pr-83");
  });

  it("refuses comment without a board", async () => {
    const { run } = await setup();

    const result = await run(["comment"]);

    expect(result.code).toBe(1);
    expect(result.stderr).toContain("--board");
  });
});
