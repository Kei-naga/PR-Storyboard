import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PrFile } from "../schemas/index.js";
import { readGitChange } from "./git-change.js";

type Files = Record<string, string | Buffer | null>;

const UNKNOWN_SHA = "1".repeat(40);

let root: string;
/** Where the pull request is pushed to. */
let origin: string;
/** The repository of the person who writes the pull request. */
let author: string;

function git(cwd: string, ...args: ReadonlyArray<string>): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

/** Commits `files` in the author's repository; null deletes a file. */
function commit(message: string, files: Files): string {
  for (const [name, content] of Object.entries(files)) {
    const target = path.join(author, name);
    if (content === null) {
      rmSync(target);
      continue;
    }
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
  git(author, "add", "--all", "--force");
  git(author, "commit", "--quiet", "--allow-empty", "-m", message);
  return git(author, "rev-parse", "HEAD");
}

const push = () => git(author, "push", "--quiet", "origin", "--all");
const branch = (name: string) => git(author, "switch", "--quiet", "-c", name);

function cloneOrigin(...options: ReadonlyArray<string>): string {
  const dir = path.join(root, "clone");
  // Git ignores --depth for a plain local path.
  const url = `file://${origin.replaceAll("\\", "/").replace(/^(?!\/)/, "/")}`;
  git(root, "clone", "--quiet", ...options, url, dir);
  return dir;
}

beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), "behavvy-git-change-"));
  origin = path.join(root, "origin.git");
  author = path.join(root, "author");
  git(root, "init", "--quiet", "--bare", "-b", "main", origin);
  git(root, "init", "--quiet", "-b", "main", author);
  for (const [key, value] of [
    ["user.name", "Test Author"],
    ["user.email", "test@example.com"],
    ["commit.gpgsign", "false"],
    ["core.autocrlf", "false"],
  ] as const) {
    git(author, "config", key, value);
  }
  git(author, "remote", "add", "origin", origin);
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

/** The change from `before` to `after`, read in a clone that lacks its head. */
async function changeBetween(before: Files, after: Files) {
  const baseSha = commit("Base", before);
  push();
  const clone = cloneOrigin();
  branch("feature");
  const headSha = commit("Head", after);
  push();
  return { clone, baseSha, headSha, change: await readGitChange(clone, { baseSha, headSha }) };
}

const byPath = (files: ReadonlyArray<PrFile>) => new Map(files.map((file) => [file.path, file]));

describe("reading a change from a clone", () => {
  it("lists every kind of changed file with its counts and hunks", async () => {
    const moved = "one\ntwo\nthree\nfour\nfive\n";
    const { change } = await changeBetween(
      {
        "src/edit.ts": "a\nb\nc\n",
        "src/gone.ts": "bye\n",
        "src/old.ts": moved,
        "logo.png": Buffer.from([1, 0, 2]),
      },
      {
        "src/edit.ts": "a\nB\nc",
        "src/gone.ts": null,
        "src/old.ts": null,
        "src/new.ts": `${moved}six\n`,
        "src/added.ts": "diff --git a/x b/x\n@@ -1 +1 @@\n",
        "src/empty.ts": "",
        "logo.png": Buffer.from([1, 0, 3]),
        "日本 語.md": "x\n",
      },
    );

    expect(byPath(change.files)).toEqual(
      byPath([
        {
          path: "src/edit.ts",
          status: "modified",
          additions: 2,
          deletions: 2,
          patch: "@@ -1,3 +1,3 @@\n a\n-b\n-c\n+B\n+c\n\\ No newline at end of file",
        },
        {
          path: "src/gone.ts",
          status: "deleted",
          additions: 0,
          deletions: 1,
          patch: "@@ -1 +0,0 @@\n-bye",
        },
        {
          path: "src/new.ts",
          previousPath: "src/old.ts",
          status: "renamed",
          additions: 1,
          deletions: 0,
          patch: "@@ -3,3 +3,4 @@ two\n three\n four\n five\n+six",
        },
        {
          path: "src/added.ts",
          status: "added",
          additions: 2,
          deletions: 0,
          patch: "@@ -0,0 +1,2 @@\n+diff --git a/x b/x\n+@@ -1 +1 @@",
        },
        { path: "src/empty.ts", status: "added", additions: 0, deletions: 0 },
        { path: "logo.png", status: "modified", additions: 0, deletions: 0, binary: true },
        {
          path: "日本 語.md",
          status: "added",
          additions: 1,
          deletions: 0,
          patch: "@@ -0,0 +1 @@\n+x",
        },
      ]),
    );
    expect(new Set(change.headFiles)).toEqual(
      new Set([
        "logo.png",
        "src/added.ts",
        "src/edit.ts",
        "src/empty.ts",
        "src/new.ts",
        "日本 語.md",
      ]),
    );
  });

  it("keeps the hunks of a file that becomes a symbolic link, and of the files after it", async () => {
    const baseSha = commit("Base", { "a-link": "text\n", "b.ts": "old\n" });
    commit("Edit", { "b.ts": "new\n" });
    writeFileSync(path.join(root, "target"), "b.ts");
    const target = git(author, "hash-object", "-w", path.join(root, "target"));
    git(author, "update-index", "--cacheinfo", `120000,${target},a-link`);
    git(author, "commit", "--quiet", "-m", "Link");
    push();
    const headSha = git(author, "rev-parse", "HEAD");

    const { files } = await readGitChange(cloneOrigin(), { baseSha, headSha });

    expect(files).toMatchObject([
      {
        path: "a-link",
        status: "modified",
        patch: "@@ -1 +0,0 @@\n-text\n@@ -0,0 +1 @@\n+b.ts\n\\ No newline at end of file",
      },
      { path: "b.ts", status: "modified", patch: "@@ -1 +1 @@\n-old\n+new" },
    ]);
  });

  it("does not take text after a carriage return for the start of a file or a hunk", async () => {
    const { change } = await changeBetween(
      { "a.ts": "1\n", "b.ts": "1\n" },
      { "a.ts": "x\rdiff --git a/b b/b\r@@ -1 +1 @@\n", "b.ts": "2\n" },
    );
    expect(change.files.map((file) => file.patch)).toEqual([
      "@@ -1 +1 @@\n-1\n+x\rdiff --git a/b b/b\r@@ -1 +1 @@",
      "@@ -1 +1 @@\n-1\n+2",
    ]);
  });

  it("returns the whole diff of a file whose diff GitHub leaves out", async () => {
    const lines = Array.from({ length: 60_000 }, (_, at) => `const value${at} = ${at};`);
    const { change } = await changeBetween(
      { "src/big.ts": "" },
      { "src/big.ts": `${lines.join("\n")}\n` },
    );

    expect(change.files).toHaveLength(1);
    expect(change.files[0]).toMatchObject({ additions: 60_000, deletions: 0 });
    expect(change.files[0]?.patch?.split("\n").slice(1)).toEqual(lines.map((line) => `+${line}`));
  });

  it("compares with the commit the branch started from, not with what main has got since", async () => {
    const fork = commit("Start", { "src/api.ts": "export const first = 1;\n" });
    branch("feature");
    const headSha = commit("Feature", { "src/feature.ts": "export {};\n" });
    git(author, "switch", "--quiet", "main");
    const baseSha = commit("Main goes on", {
      "src/api.ts": "export const first = 1;\nexport const onMain = 2;\n",
      ".behavvy.yml": "language: ja\n",
    });
    push();

    const change = await readGitChange(cloneOrigin(), { baseSha, headSha });

    expect(change.baseSha).toBe(fork);
    expect(change.headSha).toBe(headSha);
    expect(change.files.map((file) => file.path)).toEqual(["src/feature.ts"]);
    expect(change.commits.map(({ sha }) => sha)).toEqual([headSha]);
    expect(change.baseSettings).toEqual({});
  });

  it("lists the commits from the oldest on, with their full messages", async () => {
    const baseSha = commit("Base", { "a.ts": "1\n" });
    const first = commit("First\n\nWhy it is needed.", { "a.ts": "2\n" });
    const headSha = commit("Second", { "a.ts": "3\n" });
    push();

    const { commits } = await readGitChange(cloneOrigin(), { baseSha, headSha });

    expect(commits).toEqual([
      {
        sha: first,
        message: "First\n\nWhy it is needed.",
        author: "Test Author",
        committedAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT/),
      },
      expect.objectContaining({ sha: headSha, message: "Second" }),
    ]);
  });

  it("reads the settings at the base, not the ones the change brings", async () => {
    const { change } = await changeBetween(
      { ".behavvy.yml": "language: ja\n", ".gitattributes": "gen/** linguist-generated\n" },
      { ".behavvy.yml": "language: en\n", ".gitattributes": null },
    );
    expect(change.baseSettings).toEqual({
      config: "language: ja\n",
      gitattributes: "gen/** linguist-generated\n",
    });
  });

  it("takes a directory for no settings file", async () => {
    const { change } = await changeBetween({ ".behavvy.yml/a": "x" }, { "a.ts": "1\n" });
    expect(change.baseSettings).toEqual({});
  });

  it("gives the same change whatever the git settings and attributes of the clone say", async () => {
    const before = Array.from({ length: 40 }, (_, at) => (at === 6 ? "" : `line ${at}`));
    const after = before.map((line, at) => (at === 5 || at === 17 ? `${line}!` : line));
    const { clone, baseSha, headSha, change } = await changeBetween(
      {
        ".gitattributes": "*.ts -diff\n*.lock binary\n",
        "a.ts": `${before.join("\n")}\n`,
        "old.ts": before.join("\n"),
        "b.lock": "1\n",
      },
      {
        "a.ts": `${after.join("\n")}\n`,
        "old.ts": null,
        "new.ts": before.join("\n"),
        "b.lock": "2\n",
      },
    );
    const files = byPath(change.files);
    expect(files.get("a.ts")?.patch).toContain("\n+line 5!\n \n line 7\n");
    expect(files.get("a.ts")?.patch?.match(/^@@/gm)).toHaveLength(2);
    expect(files.get("b.lock")?.patch).toBe("@@ -1 +1 @@\n-1\n+2");
    expect(files.get("new.ts")?.status).toBe("renamed");

    const order = path.join(root, "order");
    writeFileSync(order, "new.ts\n");
    for (const [key, value] of [
      ["diff.context", "0"],
      ["diff.interHunkContext", "20"],
      ["diff.renames", "false"],
      ["diff.algorithm", "patience"],
      ["diff.noprefix", "true"],
      ["diff.mnemonicPrefix", "true"],
      ["diff.suppressBlankEmpty", "true"],
      ["diff.orderFile", order],
      ["diff.external", "false"],
      ["color.ui", "always"],
      ["core.quotePath", "true"],
      ["log.showSignature", "true"],
      ["log.decorate", "full"],
    ] as const) {
      git(clone, "config", key, value);
    }

    expect(await readGitChange(clone, { baseSha, headSha })).toEqual(change);
  });

  it("works in a subdirectory of the clone", async () => {
    const { clone, baseSha, headSha, change } = await changeBetween(
      { "src/a.ts": "1\n", ".behavvy.yml": "language: ja\n" },
      { "src/a.ts": "2\n", "b.ts": "1\n" },
    );
    expect(await readGitChange(path.join(clone, "src"), { baseSha, headSha })).toEqual(change);
  });
});

describe("getting the commits of a change", () => {
  it("fetches what the clone lacks without touching its refs or its working tree", async () => {
    const baseSha = commit("Base", { "a.ts": "1\n" });
    push();
    const clone = cloneOrigin();
    writeFileSync(path.join(clone, "a.ts"), "uncommitted\n");
    const state = () => [
      git(clone, "for-each-ref"),
      git(clone, "rev-parse", "HEAD"),
      git(clone, "status", "--porcelain=v1", "--ignored"),
      git(clone, "worktree", "list"),
    ];
    const before = state();
    branch("feature");
    const headSha = commit("Head", { "b.ts": "1\n" });
    git(author, "tag", "v1");
    push();
    git(author, "push", "--quiet", "origin", "v1");

    await readGitChange(clone, { baseSha, headSha });

    expect(state()).toEqual(before);
  });

  it("does not need the remote once the clone has the commits", async () => {
    const { clone, baseSha, headSha, change } = await changeBetween(
      { "a.ts": "1\n" },
      { "a.ts": "2\n" },
    );
    git(clone, "remote", "remove", "origin");
    expect(await readGitChange(clone, { baseSha, headSha })).toEqual(change);
  });

  it("says where to run when the directory is not in a clone", async () => {
    await expect(
      readGitChange(root, { baseSha: UNKNOWN_SHA, headSha: UNKNOWN_SHA }),
    ).rejects.toThrow(/is not in a git repository.*Run Behavvy in a clone/s);
  });

  it("says what to check when origin does not give the commits", async () => {
    const baseSha = commit("Base", { "a.ts": "1\n" });
    push();
    await expect(readGitChange(cloneOrigin(), { baseSha, headSha: UNKNOWN_SHA })).rejects.toThrow(
      /Could not fetch.*`git fetch origin`.*not our ref/s,
    );
  });

  it("asks for the full history when a shallow clone lacks the commit the branch started from", async () => {
    commit("Start", { "a.ts": "1\n" });
    branch("feature");
    const headSha = commit("Head", { "b.ts": "1\n" });
    git(author, "switch", "--quiet", "main");
    const baseSha = commit("Main goes on", { "a.ts": "2\n" });
    push();
    const clone = cloneOrigin("--depth=1");

    await expect(readGitChange(clone, { baseSha, headSha })).rejects.toThrow(
      /git fetch --unshallow origin/,
    );

    git(clone, "fetch", "--quiet", "--unshallow", "origin");
    expect((await readGitChange(clone, { baseSha, headSha })).files).toHaveLength(1);
  });

  it("does not suggest a deeper fetch for histories that share nothing", async () => {
    const baseSha = commit("Base", { "a.ts": "1\n" });
    git(author, "switch", "--quiet", "--orphan", "feature");
    const headSha = commit("Head", { "b.ts": "1\n" });
    push();
    await expect(readGitChange(cloneOrigin(), { baseSha, headSha })).rejects.toThrow(
      /share no history/,
    );
  });

  it("rejects a commit that is not a SHA before git sees it", async () => {
    await expect(
      readGitChange(root, { baseSha: "--upload-pack=x", headSha: UNKNOWN_SHA }),
    ).rejects.toThrow(RangeError);
  });
});
