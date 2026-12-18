import path from "node:path";
import type { DependencyGraph, FactRiskSignal } from "../schemas/index.js";
import type { CodeParser } from "./code-parser.js";
import { classifyRisk } from "./constraint-signals.js";
import { isDocPath, isTestPath } from "./file-roles.js";
import type { FileContentPair } from "./public-api.js";

export interface RepoFileSnapshot {
  path: string;
  content: string;
}

const JS_EXT_SWAP: ReadonlyMap<string, ReadonlyArray<string>> = new Map([
  [".js", [".ts", ".tsx", ".mts", ".jsx"]],
  [".jsx", [".tsx", ".ts", ".js"]],
  [".mjs", [".mts", ".ts"]],
  [".cjs", [".cts", ".ts"]],
]);

const IMPLICIT_EXTENSIONS: ReadonlyArray<string> = [
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mts",
  ".cts",
  ".mjs",
  ".cjs",
  ".py",
  ".rs",
  ".go",
];

const INDEX_FILES: ReadonlyArray<string> = [
  "index.ts",
  "index.tsx",
  "index.js",
  "index.jsx",
  "index.mts",
  "index.mjs",
  "__init__.py",
  "mod.rs",
];

const PYTHON_RELATIVE_PATTERN = /^(\.+)(.*)$/;

export function normalizeRepoPath(rawPath: string): string {
  const posix = rawPath.replaceAll("\\", "/");
  return posix.replace(/^(?:\.\/)+/, "").replace(/^\/+/, "");
}

export function toModuleDir(normalizedPath: string): string {
  const idx = normalizedPath.lastIndexOf("/");
  return idx === -1 ? "." : normalizedPath.slice(0, idx);
}

function tryResolveCandidate(
  candidate: string,
  repoPathSet: ReadonlySet<string>,
): string | undefined {
  if (repoPathSet.has(candidate)) {
    return candidate;
  }
  const ext = path.posix.extname(candidate);
  const replacements = JS_EXT_SWAP.get(ext);
  if (replacements !== undefined) {
    const stem = candidate.slice(0, -ext.length);
    for (const rep of replacements) {
      const alt = `${stem}${rep}`;
      if (repoPathSet.has(alt)) {
        return alt;
      }
    }
  }
  for (const implicitExt of IMPLICIT_EXTENSIONS) {
    const withExt = `${candidate}${implicitExt}`;
    if (repoPathSet.has(withExt)) {
      return withExt;
    }
  }
  for (const indexName of INDEX_FILES) {
    const idxPath = `${candidate}/${indexName}`;
    if (repoPathSet.has(idxPath)) {
      return idxPath;
    }
  }
  return undefined;
}

export function resolveImportToFilePath(
  normalizedImporter: string,
  specifier: string,
  repoPathSet: ReadonlySet<string>,
): string | undefined {
  const importerDir = toModuleDir(normalizedImporter);

  // Relative JS/TS/generic path: ./foo or ../bar
  if (specifier.startsWith("./") || specifier.startsWith("../")) {
    const joined =
      importerDir === "."
        ? path.posix.normalize(specifier)
        : path.posix.normalize(`${importerDir}/${specifier}`);
    return tryResolveCandidate(joined, repoPathSet);
  }

  // Python relative import: .utils, ..auth.token, or ..
  const pyMatch = PYTHON_RELATIVE_PATTERN.exec(specifier);
  if (pyMatch !== null) {
    const dots = (pyMatch[1] as string).length;
    const rest = pyMatch[2] as string;
    const dirParts = importerDir === "." ? [] : importerDir.split("/");
    const upLevels = dots - 1;
    if (upLevels > dirParts.length) {
      return undefined;
    }
    const baseParts = dirParts.slice(0, dirParts.length - upLevels);
    const modParts = rest.length > 0 ? rest.split(".") : [];
    return tryResolveCandidate([...baseParts, ...modParts].join("/"), repoPathSet);
  }

  // Rust crate:: or super:: import (both prefixes are 7 characters)
  if (specifier.startsWith("crate::") || specifier.startsWith("super::")) {
    const segments = specifier.slice(7).split("::");
    const baseDir = specifier.startsWith("crate::") ? "src" : path.posix.dirname(importerDir);
    for (let len = segments.length; len >= 1; len -= 1) {
      const prefix = segments.slice(0, len).join("/");
      const candidate = baseDir === "." ? prefix : `${baseDir}/${prefix}`;
      const resolved = tryResolveCandidate(candidate, repoPathSet);
      if (resolved !== undefined) {
        return resolved;
      }
    }
    return undefined;
  }

  // Go package import: walk specifier path suffixes from longest to shortest
  if (normalizedImporter.endsWith(".go") && specifier.includes("/")) {
    const goFileByDir = new Map<string, string>();
    for (const repoPath of repoPathSet) {
      if (repoPath.endsWith(".go")) {
        goFileByDir.set(toModuleDir(repoPath), repoPath);
      }
    }
    let suffix = specifier;
    for (;;) {
      const match = goFileByDir.get(suffix);
      if (match !== undefined) {
        return match;
      }
      const slash = suffix.indexOf("/");
      if (slash === -1) {
        return undefined;
      }
      suffix = suffix.slice(slash + 1);
    }
  }

  return undefined;
}

export function buildDependencyGraph(
  repoFiles: ReadonlyArray<RepoFileSnapshot>,
  changedIncludedPaths: ReadonlyArray<string>,
  parser: CodeParser,
): DependencyGraph {
  const changedDirs = new Set(
    changedIncludedPaths.map((filePath) => toModuleDir(normalizeRepoPath(filePath))),
  );
  if (changedDirs.size === 0) {
    return { modules: [], edges: [] };
  }

  const normalizedFiles = repoFiles.map((file) => ({
    path: normalizeRepoPath(file.path),
    content: file.content,
  }));
  const repoPathSet = new Set(normalizedFiles.map((file) => file.path));

  const includedModules = new Set<string>(changedDirs);
  const edgeKeys = new Set<string>();

  for (const file of normalizedFiles) {
    const fromDir = toModuleDir(file.path);
    const parsed = parser.parse(file.path, file.content);
    for (const imp of parsed.imports) {
      const targetPath = resolveImportToFilePath(file.path, imp.specifier, repoPathSet);
      if (targetPath === undefined) {
        continue;
      }
      const toDir = toModuleDir(targetPath);
      if (fromDir === toDir) {
        continue;
      }
      // Keep only edges incident to changed directories (direct 1-hop impact scope).
      if (!changedDirs.has(fromDir) && !changedDirs.has(toDir)) {
        continue;
      }
      const key = `${fromDir}\0${toDir}`;
      edgeKeys.add(key);
      includedModules.add(fromDir);
      includedModules.add(toDir);
    }
  }

  // Default Array.prototype.sort() uses locale-independent UTF-16 code-unit order.
  // Because NUL (\0) sorts below every path character, sorting `from\0to` orders by from then to.
  const modules = [...includedModules].sort().map((id) => ({ id, changed: changedDirs.has(id) }));

  const edges = [...edgeKeys].sort().map((key) => {
    const [from, to] = key.split("\0") as [string, string];
    return { from, to };
  });

  return { modules, edges };
}

// Tests and docs reach across modules without being part of the architecture.
const isModuleCode = (filePath: string): boolean => !isTestPath(filePath) && !isDocPath(filePath);

interface ParsedRepoFile {
  path: string;
  specifiers: ReadonlyArray<string>;
}

/** Maps each `from\0to` directory pair to the module-code files in `from` that import `to`. */
function collectModuleImporters(files: ReadonlyArray<ParsedRepoFile>): Map<string, Set<string>> {
  const pathSet = new Set(files.map((file) => file.path));
  const importers = new Map<string, Set<string>>();
  for (const file of files) {
    if (!isModuleCode(file.path)) {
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
  repoFiles: ReadonlyArray<RepoFileSnapshot>,
  changedFiles: ReadonlyArray<FileContentPair>,
  parser: CodeParser,
): Array<FactRiskSignal> {
  // Without the base of every file the PR changed, no dependency can be told apart as new.
  if (changedFiles.some((file) => file.status !== "added" && file.baseContent === undefined)) {
    return [];
  }
  const parse = (filePath: string, content: string): ParsedRepoFile => ({
    path: normalizeRepoPath(filePath),
    specifiers: parser.parse(filePath, content).imports.map((imp) => imp.specifier),
  });
  const changedPaths = new Set(changedFiles.map((file) => normalizeRepoPath(file.path)));
  const head = repoFiles.map((file) => parse(file.path, file.content));
  // An unchanged file is the same at base, so its head parse serves both sides.
  const base = [
    ...head.filter((file) => !changedPaths.has(file.path)),
    ...changedFiles
      .filter((file) => file.status !== "added")
      .map((file) => parse(file.previousPath ?? file.path, file.baseContent as string)),
  ];
  const baseImporters = collectModuleImporters(base);
  const headImporters = collectModuleImporters(head);

  return [...headImporters.keys()]
    .filter((key) => !baseImporters.has(key))
    .sort()
    .map((key) => {
      const [from, to] = key.split("\0") as [string, string];
      return classifyRisk({
        kind: "module-dependency-new",
        severity: "medium",
        title: `New module dependency: ${from} -> ${to}`,
        evidence: [...(headImporters.get(key) as Set<string>)].sort().map((path) => ({ path })),
      });
    });
}
