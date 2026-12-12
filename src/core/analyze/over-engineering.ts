import type { FactRiskSignal } from "../schemas/index.js";
import type { CodeParser } from "./code-parser.js";
import {
  normalizeRepoPath,
  type RepoFileSnapshot,
  resolveImportToFilePath,
  toModuleDir,
} from "./dependency-graph.js";
import { matchGlob } from "./glob.js";
import type { FileContentPair } from "./public-api.js";

const TEST_FILE_PATTERNS: ReadonlyArray<string> = [
  "*.test.*",
  "*.spec.*",
  "*_test.*",
  "**/__tests__/**",
  "**/tests/**",
];

const ENTRYPOINT_BASENAME_PATTERN = /^(?:index|main|bin|mod|lib)\.[^.]+$/i;

function isTestFilePath(normalizedPath: string): boolean {
  return TEST_FILE_PATTERNS.some((pattern) => matchGlob(normalizedPath, pattern));
}

function isEntrypointFilePath(normalizedPath: string): boolean {
  const slashIdx = normalizedPath.lastIndexOf("/");
  const baseName = slashIdx === -1 ? normalizedPath : normalizedPath.slice(slashIdx + 1);
  return ENTRYPOINT_BASENAME_PATTERN.test(baseName);
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function detectOverEngineeringSignals(
  repoFiles: ReadonlyArray<RepoFileSnapshot>,
  changedFiles: ReadonlyArray<FileContentPair>,
  parser: CodeParser,
): Array<FactRiskSignal> {
  if (repoFiles.length === 0) {
    return [];
  }

  const normalizedRepoFiles = repoFiles.map((file) => ({
    path: normalizeRepoPath(file.path),
    content: file.content,
  }));
  const repoPathSet = new Set(normalizedRepoFiles.map((file) => file.path));

  const implByTarget = new Map<string, Set<string>>();
  const wildcardImportedFiles = new Set<string>();
  const importedSymbolsByTarget = new Map<string, Set<string>>();

  for (const file of normalizedRepoFiles) {
    const parsed = parser.parse(file.path, file.content);

    for (const impl of parsed.implementations) {
      let set = implByTarget.get(impl.targetName);
      if (set === undefined) {
        set = new Set<string>();
        implByTarget.set(impl.targetName, set);
      }
      set.add(`${file.path}:${impl.implementorName}`);
    }

    for (const imp of parsed.imports) {
      const targetPath = resolveImportToFilePath(file.path, imp.specifier, repoPathSet);
      if (targetPath === undefined || targetPath === file.path) {
        continue;
      }
      for (const name of imp.importedNames) {
        if (name === "*") {
          wildcardImportedFiles.add(targetPath);
        } else {
          let symbols = importedSymbolsByTarget.get(targetPath);
          if (symbols === undefined) {
            symbols = new Set<string>();
            importedSymbolsByTarget.set(targetPath, symbols);
          }
          symbols.add(name);
        }
      }
    }
  }

  const byTitle = new Map<string, FactRiskSignal>();

  for (const file of changedFiles) {
    if (file.headContent === undefined) {
      continue;
    }
    if (file.status !== "added" && file.baseContent === undefined) {
      continue;
    }
    const normalizedPath = normalizeRepoPath(file.path);
    if (isTestFilePath(normalizedPath)) {
      continue;
    }

    const baseParsed = parser.parse(normalizedPath, file.baseContent ?? "");
    const headParsed = parser.parse(normalizedPath, file.headContent);

    // 1. Single-implementation newly added abstractions
    const baseAbstractionNames = new Set(baseParsed.abstractions.map((a) => a.name));
    const newAbstractionsByName = new Map(
      headParsed.abstractions
        .filter((abs) => !baseAbstractionNames.has(abs.name))
        .map((abs) => [abs.name, abs]),
    );
    for (const abs of newAbstractionsByName.values()) {
      const impls = implByTarget.get(abs.name);
      if (impls !== undefined && impls.size === 1) {
        const onlyImpl = [...impls][0] as string;
        const title = `Single-implementation abstraction "${abs.name}" in ${file.path}`;
        byTitle.set(title, {
          kind: "over-engineering",
          severity: "low",
          title,
          detail: `New ${abs.kind} "${abs.name}" has only 1 implementation (${onlyImpl}).`,
          evidence: [{ path: file.path }],
        });
      }
    }

    // 2. Unused newly added exports (skipping entrypoint/barrel files)
    if (isEntrypointFilePath(normalizedPath)) {
      continue;
    }
    const baseExportNames = new Set(baseParsed.exports.map((e) => e.name));
    const newExportNames = [
      ...new Set(
        headParsed.exports
          .map((e) => e.name)
          .filter((name) => name !== "*" && !baseExportNames.has(name)),
      ),
    ].sort();

    if (newExportNames.length === 0 || wildcardImportedFiles.has(normalizedPath)) {
      continue;
    }

    const importedHere = importedSymbolsByTarget.get(normalizedPath);
    const fileDir = toModuleDir(normalizedPath);
    const siblingGoFiles = normalizedPath.endsWith(".go")
      ? normalizedRepoFiles.filter(
          (other) =>
            other.path !== normalizedPath &&
            other.path.endsWith(".go") &&
            toModuleDir(other.path) === fileDir,
        )
      : [];

    const unused = newExportNames.filter(
      (name) =>
        !importedHere?.has(name) &&
        !siblingGoFiles.some((sibling) =>
          new RegExp(`\\b${escapeRegExp(name)}\\b`).test(sibling.content),
        ),
    );

    if (unused.length > 0) {
      const title = `Unused new export in ${file.path}`;
      byTitle.set(title, {
        kind: "over-engineering",
        severity: "low",
        title,
        detail: `Unused exports: ${unused.join(", ")}`,
        evidence: [{ path: file.path }],
      });
    }
  }

  return [...byTitle.keys()].sort().map((title) => byTitle.get(title) as FactRiskSignal);
}
