import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  CONFIG_PATH,
  GITATTRIBUTES_PATH,
  SAFE_GIT_CONFIG_ARGS,
  validateGitSha,
} from "../analyze/index.js";
import type { BaseSettings, PrCommit, PrData, PrFile, PrFileStatus } from "../schemas/index.js";

const execFileAsync = promisify(execFile);

/** What git tells about a change. `baseSha` is the commit the change starts from (ADR-0044). */
export type GitChange = Required<
  Pick<PrData, "baseSha" | "headSha" | "commits" | "files" | "headFiles" | "baseSettings">
>;

type Git = (...args: ReadonlyArray<string>) => Promise<string>;

const GIT_ENV: Readonly<Record<string, string>> = {
  // A server has no terminal to ask for a password at, and would wait for an answer forever.
  GIT_TERMINAL_PROMPT: "0",
  // The empty tree: a `-diff` in the .gitattributes that is checked out would hide a file.
  GIT_ATTR_SOURCE: "4b825dc642cb6eb9a060e54bf8d69288fbee4904",
  GIT_DIFF_OPTS: "",
  GIT_NO_REPLACE_OBJECTS: "1",
};

// `diff-tree` rather than `diff`, which follows many more of the user's settings.
const DIFF_TREE: ReadonlyArray<string> = [
  "-c",
  "diff.suppressBlankEmpty=false",
  "-c",
  "core.attributesFile=",
  "diff-tree",
  "-r",
  "--no-ext-diff",
  "--no-textconv",
  "--no-color",
  "--no-relative",
  "--diff-algorithm=myers",
  "--indent-heuristic",
  "--submodule=short",
  "--ignore-submodules=none",
  "--find-renames=50%",
  "-l1000",
];

function gitIn(repoDir: string): Git {
  return async (...args) => {
    const { stdout } = await execFileAsync("git", [...SAFE_GIT_CONFIG_ARGS, ...args], {
      cwd: repoDir,
      encoding: "utf8",
      env: { ...process.env, ...GIT_ENV },
      maxBuffer: Number.POSITIVE_INFINITY,
    });
    return stdout;
  };
}

/** What git printed about its failure, else what kept it from running. */
function reasonOf(error: unknown): string {
  const stderr = error instanceof Error && "stderr" in error ? String(error.stderr).trim() : "";
  return stderr || (error instanceof Error ? error.message : String(error));
}

const splitNul = (text: string): Array<string> => text.split("\0").slice(0, -1);

/** Gets the commits the clone lacks from `origin`, without writing any ref. */
async function requireCommits(
  git: Git,
  repoDir: string,
  shas: ReadonlyArray<string>,
): Promise<void> {
  try {
    await git("rev-parse", "--git-dir");
  } catch (error) {
    throw new Error(
      `${repoDir} is not in a git repository that can be read. Run Behavvy in a clone of the repository of the pull request. Git says: ${reasonOf(error)}`,
    );
  }
  const present = await Promise.all(
    shas.map((sha) =>
      git("cat-file", "-e", `${sha}^{commit}`).then(
        () => true,
        () => false,
      ),
    ),
  );
  const missing = shas.filter((_, index) => !present[index]);
  if (missing.length === 0) return;
  try {
    await git(
      "fetch",
      "--quiet",
      "--no-tags",
      "--no-prune",
      "--no-write-fetch-head",
      "--no-recurse-submodules",
      "--refmap=",
      "origin",
      ...missing,
    );
  } catch (error) {
    throw new Error(
      `Could not fetch the commits of the pull request from \`origin\` in ${repoDir}. Run Behavvy in a clone of the repository of the pull request, and check that \`git fetch origin\` works there. Git says: ${reasonOf(error)}`,
    );
  }
}

async function findMergeBase(git: Git, baseSha: string, headSha: string): Promise<string> {
  try {
    return (await git("merge-base", baseSha, headSha)).trim();
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === 1)) throw error;
  }
  const shallow = (await git("rev-parse", "--is-shallow-repository")).trim() === "true";
  throw new Error(
    shallow
      ? "This clone is shallow and lacks the commit the pull request started from. Run `git fetch --unshallow origin` in it, then try again."
      : `The base ${baseSha} and the head ${headSha} of the pull request share no history, so there is no change to compare.`,
  );
}

async function readCommits(git: Git, baseSha: string, headSha: string): Promise<Array<PrCommit>> {
  const fields = splitNul(
    await git(
      "log",
      "-z",
      "--reverse",
      "--topo-order",
      "--no-show-signature",
      "--no-color",
      "--encoding=UTF-8",
      "--format=%H%x00%an%x00%cI%x00%B",
      `${baseSha}..${headSha}`,
      "--",
    ),
  );
  const commits: Array<PrCommit> = [];
  for (let at = 0; at < fields.length; at += 4) {
    const [sha = "", author = "", committedAt = "", message = ""] = fields.slice(at, at + 4);
    commits.push({ sha, message: message.trimEnd(), author, committedAt });
  }
  return commits;
}

function statusOf(letter: string | undefined): PrFileStatus {
  switch (letter) {
    case "A":
      return "added";
    case "D":
      return "deleted";
    case "R":
      return "renamed";
    default:
      return "modified";
  }
}

async function readFiles(git: Git, baseSha: string, headSha: string): Promise<Array<PrFile>> {
  const [listing, patches] = await Promise.all([
    git(...DIFF_TREE, "-z", "--raw", "--numstat", baseSha, headSha),
    git(...DIFF_TREE, "--unified=3", "--inter-hunk-context=0", baseSha, headSha),
  ]);
  const tokens = splitNul(listing);
  // Every line inside a hunk starts with a space, `+`, `-`, or `\`. Not a regular expression with
  // `^`, which also matches after a carriage return inside a line.
  const sections = `\n${patches.slice(0, -1)}`.split("\ndiff --git ").slice(1);
  let at = 0;
  let section = 0;

  const changed: Array<{ path: string; previousPath?: string; letter: string | undefined }> = [];
  while (tokens[at]?.startsWith(":")) {
    const letter = tokens[at]?.split(" ")[4]?.[0];
    const path = tokens[at + 1] ?? "";
    const renamedTo = letter === "R" ? tokens[at + 2] : undefined;
    changed.push(
      renamedTo !== undefined ? { path: renamedTo, previousPath: path, letter } : { path, letter },
    );
    at += renamedTo !== undefined ? 3 : 2;
  }

  const files = changed.map(({ letter, ...paths }): PrFile => {
    const [additions, deletions] = (tokens[at] ?? "").split("\t");
    at += letter === "R" ? 3 : 1;
    // Git shows a change of type, such as to a symbolic link, as a deletion and an addition.
    const own = sections.slice(section, letter === "T" ? section + 2 : section + 1);
    section += own.length;
    const hunks = own.flatMap((text) => {
      const start = text.indexOf("\n@@ ");
      return start === -1 ? [] : [text.slice(start + 1)];
    });
    const binary = additions === "-";
    return {
      ...paths,
      status: statusOf(letter),
      additions: binary ? 0 : Number(additions),
      deletions: binary ? 0 : Number(deletions),
      ...(hunks.length > 0 ? { patch: hunks.join("\n") } : {}),
      ...(binary ? { binary } : {}),
    };
  });
  if (at !== tokens.length || section !== sections.length) {
    throw new Error(`Could not match the diff from ${baseSha} to ${headSha} to its files.`);
  }
  return files;
}

interface TreeEntry {
  path: string;
  type: string | undefined;
  oid: string | undefined;
}

async function listTree(git: Git, ...args: ReadonlyArray<string>): Promise<Array<TreeEntry>> {
  return splitNul(await git("ls-tree", "-z", "--full-tree", ...args)).map((entry) => {
    const tab = entry.indexOf("\t");
    const [, type, oid] = entry.slice(0, tab).split(" ");
    return { path: entry.slice(tab + 1), type, oid };
  });
}

async function readHeadFiles(git: Git, headSha: string): Promise<Array<string>> {
  // Git allows a whitespace-only file name, which PrData rejects; such a file is never a test.
  return (await listTree(git, "-r", headSha)).flatMap(({ path, type }) =>
    type === "blob" && /\S/.test(path) ? [path] : [],
  );
}

async function readBaseSettings(git: Git, baseSha: string): Promise<BaseSettings> {
  const entries = await listTree(git, baseSha, "--", CONFIG_PATH, GITATTRIBUTES_PATH);
  const read = async (path: string): Promise<string | undefined> => {
    const oid = entries.find((entry) => entry.path === path && entry.type === "blob")?.oid;
    return oid !== undefined ? git("cat-file", "blob", oid) : undefined;
  };
  const [config, gitattributes] = await Promise.all([read(CONFIG_PATH), read(GITATTRIBUTES_PATH)]);
  return {
    ...(config !== undefined ? { config } : {}),
    ...(gitattributes !== undefined ? { gitattributes } : {}),
  };
}

/**
 * Reads the change that merging `headSha` into `baseSha` brings, from the clone that `repoDir` is
 * in. Rejects with what to do when the clone cannot tell the whole change.
 */
export async function readGitChange(
  repoDir: string,
  tips: { baseSha: string; headSha: string },
): Promise<GitChange> {
  const baseTip = validateGitSha(tips.baseSha);
  const headSha = validateGitSha(tips.headSha);
  const git = gitIn(repoDir);
  await requireCommits(git, repoDir, [baseTip, headSha]);
  const baseSha = await findMergeBase(git, baseTip, headSha);
  const [commits, files, headFiles, baseSettings] = await Promise.all([
    readCommits(git, baseTip, headSha),
    readFiles(git, baseSha, headSha),
    readHeadFiles(git, headSha),
    readBaseSettings(git, baseSha),
  ]);
  return { baseSha, headSha, commits, files, headFiles, baseSettings };
}
