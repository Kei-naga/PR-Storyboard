import type { FactFile, Facts } from "../core/index.js";
import type { PinnedChange } from "./pinned-changes.js";

// Clients cut or refuse long tool results (Claude Code at 25,000 tokens by default). This counts
// characters of serialized data; the instructions and the schema of start_board come on top.
export const MAX_DATA_CHARS = 40_000;
const MIN_FILE_LIST_CHARS = 10_000;
const MAX_VERIFICATION_CHARS = 5_000;

/** Escapes `<`, `>` and `&`, so that no value can close the `<untrusted_pr_data>` tag early. */
function serialize(value: unknown): string {
  return JSON.stringify(value)
    .replaceAll("<", "\\u003c")
    .replaceAll(">", "\\u003e")
    .replaceAll("&", "\\u0026");
}

export function untrustedBlock(value: unknown): string {
  return `<untrusted_pr_data>\n${serialize(value)}\n</untrusted_pr_data>`;
}

const sizeOf = (value: unknown): number => serialize(value).length;

/**
 * The longest prefix whose serialized items fit, counting one comma per item. The first item is
 * always taken, or a list with an item too long to fit could never be read past it.
 */
function takeWhileFits<T>(items: ReadonlyArray<T>, maxChars: number): Array<T> {
  let used = 0;
  const end = items.findIndex((item, index) => {
    used += sizeOf(item) + 1;
    return used > maxChars && index > 0;
  });
  return end === -1 ? [...items] : items.slice(0, end);
}

function partition<T>(items: ReadonlyArray<T>, comesFirst: (item: T) => boolean): Array<T> {
  return [...items.filter(comesFirst), ...items.filter((item) => !comesFirst(item))];
}

/** The order files are listed in, so that a cut list loses noise before anything else. */
const listedFiles = (facts: Facts): Array<FactFile> =>
  partition(facts.files, (file) => file.classification === "included");

export interface StartData {
  data: unknown;
  omittedFiles: number;
  omittedPatches: number;
  omittedVerificationFiles: number;
}

/**
 * What a narrative is written from. The overview and the risks are never cut; the tests, the file
 * list, and the patches share what they leave, in that order.
 */
export function startData({ pr, facts }: PinnedChange): StartData {
  const { change, stats, risks, coverage, dependencyGraph } = facts;
  const overview = {
    change,
    stats,
    risks,
    coverage,
    ...(dependencyGraph !== undefined ? { dependencyGraph } : {}),
  };
  // A change over the size limit gets a facts-only board: there is no narrative to write.
  if (stats.truncated) {
    return {
      data: { facts: overview },
      omittedFiles: 0,
      omittedPatches: 0,
      omittedVerificationFiles: 0,
    };
  }

  let left = MAX_DATA_CHARS - sizeOf({ facts: overview, commits: pr.commits });

  const changedPaths = new Set(facts.files.map((file) => file.path));
  const tests = partition(facts.verificationFiles, (path) => changedPaths.has(path));
  const verificationFiles = takeWhileFits(tests, MAX_VERIFICATION_CHARS);
  left -= sizeOf(verificationFiles);

  const allFiles = listedFiles(facts);
  const listed = takeWhileFits(allFiles, Math.max(left, MIN_FILE_LIST_CHARS));
  left -= sizeOf(listed);

  const patches = new Map(pr.files.map((file) => [file.path, file.patch]));
  let omittedPatches = 0;
  const files = listed.map((file) => {
    const patch = patches.get(file.path);
    if (patch === undefined) return file;
    const size = sizeOf({ patch });
    if (file.classification === "noise" || size > left) {
      omittedPatches += 1;
      return { ...file, patchOmitted: true };
    }
    left -= size;
    return { ...file, patch };
  });

  return {
    data: { facts: { ...overview, verificationFiles, files }, commits: pr.commits },
    omittedFiles: allFiles.length - listed.length,
    omittedPatches,
    omittedVerificationFiles: tests.length - verificationFiles.length,
  };
}

/** Where the longest beginning of `text` that fits ends: after a line if there is one. */
function pieceEnd(text: string, maxChars: number): number {
  let used = 0;
  let lineEnd = 0;
  for (let at = 0; at < text.length; ) {
    const char = String.fromCodePoint(text.codePointAt(at) ?? 0);
    used += sizeOf(char) - 2;
    if (used > maxChars) return lineEnd > 0 ? lineEnd : at;
    at += char.length;
    if (char === "\n") lineEnd = at;
  }
  return text.length;
}

export interface ReadData<T> {
  files: Array<T>;
  /** The arguments that read the rest; absent once everything asked for was returned. */
  next?: { paths?: Array<string>; offset: number };
}

export interface FilePatch {
  path: string;
  /** Absent when there is no text to show, as for a binary file. */
  patch?: string;
}

/** The patches of `paths`, from `offset` characters into the first one. */
export function readPatches(
  { pr }: PinnedChange,
  paths: ReadonlyArray<string>,
  offset: number,
): ReadData<FilePatch> {
  const patches = new Map(pr.files.map((file) => [file.path, file.patch]));
  const files: Array<FilePatch> = [];
  let left = MAX_DATA_CHARS;
  for (const [index, path] of paths.entries()) {
    const patch = patches.get(path)?.slice(index === 0 ? offset : 0);
    const entry: FilePatch = { path, ...(patch !== undefined ? { patch } : {}) };
    const size = sizeOf(entry) + 1;
    if (size <= left) {
      files.push(entry);
      left -= size;
      continue;
    }
    // Only a patch too long for a whole response is split.
    if (index > 0 || patch === undefined) {
      return { files, next: { paths: paths.slice(index), offset: 0 } };
    }
    const end = pieceEnd(patch, left - sizeOf({ path, patch: "" }) - 1);
    return {
      files: [{ path, patch: patch.slice(0, end) }],
      next: { paths: [...paths], offset: offset + end },
    };
  }
  return { files };
}

/** The changed files from the `offset`-th on, without their patches. */
export function listFiles({ facts }: PinnedChange, offset: number): ReadData<FactFile> {
  const rest = listedFiles(facts).slice(offset);
  const files = takeWhileFits(rest, MAX_DATA_CHARS);
  return {
    files,
    ...(files.length < rest.length ? { next: { offset: offset + files.length } } : {}),
  };
}
