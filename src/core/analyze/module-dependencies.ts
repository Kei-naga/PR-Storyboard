import type { FactRiskSignal, Facts, PrData } from "../schemas/index.js";
import type { CodeParser } from "./code-parser.js";
import type { StoryboardConfig } from "./config.js";
import { classifyRisk } from "./constraint-signals.js";
import {
  normalizeRepoPath,
  type RepoFileSnapshot,
  resolveImportToFilePath,
  toModuleDir,
} from "./dependency-graph.js";
import { DEFAULT_FILE_ROLES, type FileRoles } from "./file-roles.js";
import type { RepoAnalysisSnapshot } from "./worktree.js";

/** The repository on both sides of a PR, as far as the snapshot could read it. */
export interface ModuleSides {
  /** Every readable repository file at head. */
  headFiles: ReadonlyArray<RepoFileSnapshot>;
  /** The readable base content of every file the PR changed, at its base path. */
  baseFiles: ReadonlyArray<RepoFileSnapshot>;
  /** The head path of every file the PR changed. */
  changedPaths: ReadonlyArray<string>;
  /** Where the changed noise files lived at base; they import as noise, not as module code. */
  baseNoisePaths: ReadonlyArray<string>;
  /** Where the changed noise files live at head. */
  headNoisePaths: ReadonlyArray<string>;
}

interface ParsedRepoFile {
  path: string;
  specifiers: ReadonlyArray<string>;
}

/** Maps each `from\0to` directory pair to the module-code files in `from` that import `to`. */
function collectModuleImporters(
  files: ReadonlyArray<ParsedRepoFile>,
  noisePaths: ReadonlySet<string>,
  roles: FileRoles,
): Map<string, Set<string>> {
  const pathSet = new Set(files.map((file) => file.path));
  const importers = new Map<string, Set<string>>();
  for (const file of files) {
    // Tests and docs reach across modules without being part of the architecture.
    if (!roles.isPlainPath(file.path) || noisePaths.has(file.path)) {
      continue;
    }
    const fromDir = toModuleDir(file.path);
    for (const specifier of file.specifiers) {
      const targetPath = resolveImportToFilePath(file.path, specifier, pathSet);
      if (targetPath === undefined) {
        continue;
      }
      const toDir = toModuleDir(targetPath);
      if (toDir === fromDir) {
        continue;
      }
      const key = `${fromDir}\0${toDir}`;
      const paths = importers.get(key);
      if (paths === undefined) {
        importers.set(key, new Set([file.path]));
      } else {
        paths.add(file.path);
      }
    }
  }
  return importers;
}

export function detectNewModuleDependencies(
  sides: ModuleSides,
  parser: CodeParser,
  roles: FileRoles = DEFAULT_FILE_ROLES,
): Array<FactRiskSignal> {
  const parse = (file: RepoFileSnapshot): ParsedRepoFile => ({
    path: normalizeRepoPath(file.path),
    specifiers: parser.parse(file.path, file.content).imports.map((imp) => imp.specifier),
  });
  const changedPaths = new Set(sides.changedPaths.map(normalizeRepoPath));
  const head = sides.headFiles.map(parse);
  // An unchanged file is the same at base, so its head parse serves both sides.
  const base = [
    ...head.filter((file) => !changedPaths.has(file.path)),
    ...sides.baseFiles.map(parse),
  ];
  const baseImporters = collectModuleImporters(
    base,
    new Set(sides.baseNoisePaths.map(normalizeRepoPath)),
    roles,
  );
  const headImporters = collectModuleImporters(
    head,
    new Set(sides.headNoisePaths.map(normalizeRepoPath)),
    roles,
  );

  return [...headImporters.keys()]
    .filter((key) => !baseImporters.has(key))
    .sort()
    .map((key) => {
      const [from, to] = key.split("\0") as [string, string];
      return classifyRisk({
        kind: "module-dependency-new",
        severity: "medium",
        from,
        to,
        evidence: [...(headImporters.get(key) as Set<string>)].sort().map((path) => ({ path })),
      });
    });
}

// A PR that builds a new area adds a dependency with almost every directory, so the repository asks
// for this signal. It needs the repository at both sides, so only a snapshot with its base.
export function detectModuleDependencyRisks(
  pr: PrData,
  facts: Facts,
  snapshot: RepoAnalysisSnapshot | undefined,
  parser: CodeParser,
  config: StoryboardConfig,
  roles: FileRoles = DEFAULT_FILE_ROLES,
): Array<FactRiskSignal> {
  if (config.risk.moduleDependencies !== true || snapshot?.baseFiles === undefined) {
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
    roles,
  );
}
