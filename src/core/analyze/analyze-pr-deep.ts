import type { FactRiskSignal, Facts, PrData } from "../schemas/index.js";
import { type AnalyzePrOptions, analyzePr } from "./analyze-pr.js";
import {
  type CodeParser,
  createRegexCodeParser,
  createTreeSitterCodeParser,
} from "./code-parser.js";
import {
  buildDependencyGraph,
  detectNewModuleDependencies,
  type RepoFileSnapshot,
} from "./dependency-graph.js";
import { detectOverEngineeringSignals } from "./over-engineering.js";
import { detectPublicApiChanges, type FileContentPair } from "./public-api.js";
import { type RepoAnalysisSnapshot, tryLoadRepoAnalysisSnapshotFromGit } from "./worktree.js";

export interface AnalyzePrDeepOptions extends AnalyzePrOptions {
  /** Local git repository directory used to create a disposable read-only worktree at `pr.headSha`. */
  repoDir?: string;
  /** Pre-loaded repository snapshot (preferred in deterministic tests without git I/O). */
  repoSnapshot?: RepoAnalysisSnapshot;
  /** Custom code parser (defaults to the singleton tree-sitter WASM parser with regex fallback). */
  parser?: CodeParser;
}

function compareUtf16(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function extractPatchHeadContent(patch: string): string {
  return patch
    .split(/\r?\n/)
    .filter((line) => (line.startsWith("+") && !line.startsWith("+++ ")) || line.startsWith(" "))
    .map((line) => line.slice(1))
    .join("\n");
}

function buildPatchOnlyFallback(
  pr: PrData,
  includedPaths: ReadonlySet<string>,
): { repoFiles: Array<RepoFileSnapshot>; changedFilePairs: Array<FileContentPair> } {
  const repoFiles: Array<RepoFileSnapshot> = [];
  const changedFilePairs: Array<FileContentPair> = [];
  for (const file of pr.files) {
    if (!includedPaths.has(file.path)) {
      continue;
    }
    if (file.status !== "deleted") {
      repoFiles.push({
        path: file.path,
        content: file.patch !== undefined ? extractPatchHeadContent(file.patch) : "",
      });
    }
    changedFilePairs.push({
      path: file.path,
      status: file.status,
      ...(file.patch !== undefined ? { patch: file.patch } : {}),
    });
  }
  return { repoFiles, changedFilePairs };
}

function mergeRisks(
  baseRisks: ReadonlyArray<FactRiskSignal>,
  extraRisks: ReadonlyArray<FactRiskSignal>,
): Array<FactRiskSignal> {
  const byTitle = new Map<string, FactRiskSignal>();
  for (const risk of baseRisks) {
    byTitle.set(risk.title, risk);
  }
  for (const risk of extraRisks) {
    byTitle.set(risk.title, risk);
  }
  return [...byTitle.values()].sort((a, b) => compareUtf16(a.title, b.title));
}

// New module dependencies need the repository at both sides, so only a snapshot with its base.
function detectModuleDependencyRisks(
  pr: PrData,
  facts: Facts,
  snapshot: RepoAnalysisSnapshot | undefined,
  parser: CodeParser,
): Array<FactRiskSignal> {
  if (snapshot?.baseFiles === undefined) {
    return [];
  }
  // A renamed noise file is noise at both of its paths, and only there: another file may take
  // either path on the other side.
  const noise = facts.files.filter((file) => file.classification === "noise");
  return detectNewModuleDependencies(
    {
      headFiles: snapshot.repoFiles,
      baseFiles: snapshot.baseFiles,
      changedPaths: pr.files.map((file) => file.path),
      baseNoisePaths: noise
        .filter((file) => file.status !== "added")
        .map((file) => file.previousPath ?? file.path),
      headNoisePaths: noise.filter((file) => file.status !== "deleted").map((file) => file.path),
    },
    parser,
  );
}

export async function resolveCodeParser(
  explicitParser?: CodeParser,
  loadDefaultParser: () => Promise<CodeParser> = createTreeSitterCodeParser,
): Promise<CodeParser> {
  if (explicitParser !== undefined) {
    return explicitParser;
  }
  try {
    return await loadDefaultParser();
  } catch {
    return createRegexCodeParser();
  }
}

export async function analyzePrDeep(
  pr: PrData,
  options: AnalyzePrDeepOptions = {},
): Promise<Facts> {
  const baseFacts = analyzePr(pr, options);
  const includedPathsList = baseFacts.files
    .filter((file) => file.classification === "included")
    .map((file) => file.path);
  const includedPathsSet = new Set(includedPathsList);

  if (includedPathsList.length === 0) {
    return baseFacts;
  }

  const parser = await resolveCodeParser(options.parser);

  let snapshot: RepoAnalysisSnapshot | undefined = options.repoSnapshot;
  if (snapshot === undefined && options.repoDir !== undefined) {
    try {
      snapshot = await tryLoadRepoAnalysisSnapshotFromGit(options.repoDir, pr, includedPathsSet);
    } catch {
      snapshot = undefined;
    }
  }

  let repoFiles: ReadonlyArray<RepoFileSnapshot>;
  let changedFilePairs: ReadonlyArray<FileContentPair>;
  let hasFullRepoSnapshot: boolean;

  if (snapshot !== undefined) {
    repoFiles = snapshot.repoFiles;
    changedFilePairs = snapshot.changedFilePairs;
    hasFullRepoSnapshot = true;
  } else {
    // Graceful patch-only fallback when local git history / headSha is unavailable:
    // compute cross-file import graph and shallow public-api diff, skipping repo-wide over-engineering.
    const fallback = buildPatchOnlyFallback(pr, includedPathsSet);
    repoFiles = fallback.repoFiles;
    changedFilePairs = fallback.changedFilePairs;
    hasFullRepoSnapshot = false;
  }

  const dependencyGraph = buildDependencyGraph(repoFiles, includedPathsList, parser);
  const publicApiRisks = detectPublicApiChanges(changedFilePairs, parser);
  const overEngineeringRisks = hasFullRepoSnapshot
    ? detectOverEngineeringSignals(repoFiles, changedFilePairs, parser)
    : [];
  const moduleRisks = detectModuleDependencyRisks(pr, baseFacts, snapshot, parser);

  const mergedRisks = mergeRisks(baseFacts.risks, [
    ...publicApiRisks,
    ...overEngineeringRisks,
    ...moduleRisks,
  ]);

  return {
    ...baseFacts,
    risks: mergedRisks,
    ...(dependencyGraph.modules.length > 0 ? { dependencyGraph } : {}),
  };
}
