import type { FactRiskSignal, PrFileStatus } from "../schemas/index.js";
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

const UNSET_SURFACE_NOTE =
  "not judged as public API because risk.public_api_paths is not set in .pr-storyboard.yml";

/**
 * Raises one signal per changed file. Only the configured public API paths (matched by a file's
 * path or previous path) make it a contract change: there any export change or rename is high,
 * elsewhere an export change is a low export-change. How an export changed never sets the severity,
 * since telling a compatible change from a breaking one takes each language's type system, which
 * this shallow diff does not have (ADR-0025). `publicApiPaths` left undefined means the repository
 * configured none; an empty list declares that nothing is published.
 */
export function detectPublicApiChanges(
  changedFiles: ReadonlyArray<FileContentPair>,
  parser: CodeParser,
  publicApiPaths?: ReadonlyArray<string>,
): Array<FactRiskSignal> {
  const isPublicApiPath = createGlobMatcher(publicApiPaths ?? []);
  const byTitle = new Map<string, RiskDraft>();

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
      // Nothing to diff, as for a rename that changes no line; the move itself may still count.
      baseCode = "";
      headCode = "";
    }

    const baseExports = buildExportMap(parser.parse(file.path, baseCode).exports);
    const headExports = buildExportMap(parser.parse(file.path, headCode).exports);

    const removed: Array<string> = [];
    const changed: Array<string> = [];
    const added: Array<string> = [];

    for (const [name, baseSig] of baseExports.entries()) {
      const headSig = headExports.get(name);
      if (headSig === undefined) {
        removed.push(name);
      } else if (headSig !== baseSig) {
        changed.push(name);
      }
    }
    for (const name of headExports.keys()) {
      if (!baseExports.has(name)) {
        added.push(name);
      }
    }

    const detailParts: Array<string> = [];
    if (removed.length > 0) detailParts.push(`Removed: ${removed.sort().join(", ")}`);
    if (changed.length > 0) detailParts.push(`Changed: ${changed.sort().join(", ")}`);
    if (added.length > 0) detailParts.push(`Added: ${added.sort().join(", ")}`);

    // Callers import a module by its path, so moving a surface file changes the contract by itself.
    if (
      isPublicApiPath(file.path) ||
      (file.previousPath !== undefined && isPublicApiPath(file.previousPath))
    ) {
      const renamed = file.previousPath !== undefined ? [`Renamed from ${file.previousPath}`] : [];
      if (renamed.length + detailParts.length === 0) continue;
      const title = `Public API changed in ${file.path}`;
      byTitle.set(title, {
        kind: "public-api",
        severity: "high",
        title,
        detail: [...renamed, ...detailParts].join("; "),
        evidence: [{ path: file.path }],
      });
    } else if (detailParts.length > 0) {
      const title = `Exports changed in ${file.path}`;
      byTitle.set(title, {
        kind: "export-change",
        severity: "low",
        title,
        detail: [
          ...detailParts,
          ...(publicApiPaths === undefined ? [UNSET_SURFACE_NOTE] : []),
        ].join("; "),
        evidence: [{ path: file.path }],
      });
    }
  }

  return [...byTitle.keys()].sort().map((title) => classifyRisk(byTitle.get(title) as RiskDraft));
}
