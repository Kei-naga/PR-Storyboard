import type { ExportChanges, FactRiskSignal, PrFileStatus } from "../schemas/index.js";
import type { CodeParser, ParsedExport } from "./code-parser.js";
import { classifyRisk, type RiskDraft } from "./constraint-signals.js";
import { isDocPath, isTestPath } from "./file-roles.js";
import { createGlobMatcher } from "./glob.js";

export interface FileContentPair {
  path: string;
  status: PrFileStatus;
  /** Where a renamed file lived at base. */
  previousPath?: string;
  baseContent?: string;
  headContent?: string;
  patch?: string;
}

function extractPatchSide(patch: string, sign: "+" | "-"): string {
  const headerPrefix = sign === "+" ? "+++ " : "--- ";
  return patch
    .split(/\r?\n/)
    .filter((line) => line.startsWith(sign) && !line.startsWith(headerPrefix))
    .map((line) => line.slice(1))
    .join("\n");
}

// Every `export * from` line is named after its source, so adding one changes no other.
function exportName({ name, signature }: ParsedExport): string {
  return name === "*" ? signature.slice("reexport ".length) : name;
}

function buildExportMap(exports: ReadonlyArray<ParsedExport>): Map<string, string> {
  const grouped = new Map<string, Array<string>>();
  for (const exp of exports) {
    const name = exportName(exp);
    const tagged = `${exp.kind}:${exp.signature}`;
    const entry = grouped.get(name);
    if (entry === undefined) {
      grouped.set(name, [tagged]);
    } else {
      entry.push(tagged);
    }
  }
  const result = new Map<string, string>();
  for (const [name, signatures] of grouped.entries()) {
    result.set(name, signatures.sort().join(" | "));
  }
  return result;
}

/**
 * Compares each changed file's exports at base and head, keyed by path. A file whose exports did not
 * change has no entry, and neither has a test or doc file. How an export changed is only a mark that
 * it did: telling a compatible change from a breaking one takes each language's type system, which
 * this shallow diff does not have (ADR-0025).
 */
export function detectExportChanges(
  changedFiles: ReadonlyArray<FileContentPair>,
  parser: CodeParser,
): Map<string, ExportChanges> {
  const byPath = new Map<string, ExportChanges>();

  for (const file of changedFiles) {
    if (isTestPath(file.path) || isDocPath(file.path)) {
      continue;
    }
    let baseCode: string;
    let headCode: string;
    if (file.baseContent !== undefined && file.headContent !== undefined) {
      baseCode = file.baseContent;
      headCode = file.headContent;
    } else if (file.status === "added" && file.headContent !== undefined) {
      baseCode = "";
      headCode = file.headContent;
    } else if (file.status === "deleted" && file.baseContent !== undefined) {
      baseCode = file.baseContent;
      headCode = "";
    } else if (file.patch !== undefined) {
      baseCode = extractPatchSide(file.patch, "-");
      headCode = extractPatchSide(file.patch, "+");
    } else {
      // Nothing to diff, as for a rename that changes no line.
      continue;
    }

    const baseExports = buildExportMap(parser.parse(file.path, baseCode).exports);
    const headExports = buildExportMap(parser.parse(file.path, headCode).exports);
    const baseNames = [...baseExports.keys()].sort();
    const removed = baseNames.filter((name) => !headExports.has(name));
    const changed = baseNames.filter(
      (name) => headExports.has(name) && headExports.get(name) !== baseExports.get(name),
    );
    const added = [...headExports.keys()].filter((name) => !baseExports.has(name)).sort();
    if (removed.length + changed.length + added.length > 0) {
      byPath.set(file.path, { removed, changed, added });
    }
  }

  return byPath;
}

/**
 * Raises one high signal per changed file on the configured public API paths (matched by its path or
 * previous path) whose exports changed or that was renamed. An export change anywhere else is a fact
 * on the file, never a signal (ADR-0027).
 */
export function detectPublicApiChanges(
  changedFiles: ReadonlyArray<FileContentPair>,
  exportChanges: ReadonlyMap<string, ExportChanges>,
  publicApiPaths: ReadonlyArray<string> = [],
): Array<FactRiskSignal> {
  const isPublicApiPath = createGlobMatcher(publicApiPaths);
  const byTitle = new Map<string, RiskDraft>();

  for (const file of changedFiles) {
    if (isTestPath(file.path) || isDocPath(file.path)) {
      continue;
    }
    const onSurface =
      isPublicApiPath(file.path) ||
      (file.previousPath !== undefined && isPublicApiPath(file.previousPath));
    if (!onSurface) {
      continue;
    }
    const changes = exportChanges.get(file.path);
    const details: Array<string> = [];
    // Callers import a module by its path, so moving a surface file changes the contract by itself.
    if (file.previousPath !== undefined) details.push(`Renamed from ${file.previousPath}`);
    if (changes?.removed.length) details.push(`Removed: ${changes.removed.join(", ")}`);
    if (changes?.changed.length) details.push(`Changed: ${changes.changed.join(", ")}`);
    if (changes?.added.length) details.push(`Added: ${changes.added.join(", ")}`);
    if (details.length === 0) {
      continue;
    }
    const title = `Public API changed in ${file.path}`;
    byTitle.set(title, {
      kind: "public-api",
      severity: "high",
      title,
      detail: details.join("; "),
      evidence: [{ path: file.path }],
    });
  }

  return [...byTitle.keys()].sort().map((title) => classifyRisk(byTitle.get(title) as RiskDraft));
}
