import type { FactRiskSignal, PrFileStatus } from "../schemas/index.js";
import type { CodeParser, ParsedExport } from "./code-parser.js";
import { classifyRisk, type RiskDraft } from "./constraint-signals.js";
import { isDocPath, isTestPath } from "./file-roles.js";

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

function buildExportMap(exports: ReadonlyArray<ParsedExport>): Map<string, string> {
  const grouped = new Map<string, Array<string>>();
  for (const exp of exports) {
    const entry = grouped.get(exp.name);
    const tagged = `${exp.kind}:${exp.signature}`;
    if (entry === undefined) {
      grouped.set(exp.name, [tagged]);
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

export function detectPublicApiChanges(
  changedFiles: ReadonlyArray<FileContentPair>,
  parser: CodeParser,
): Array<FactRiskSignal> {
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
      continue;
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

    if (removed.length === 0 && changed.length === 0 && added.length === 0) {
      continue;
    }

    const detailParts: Array<string> = [];
    if (removed.length > 0) detailParts.push(`Removed: ${removed.sort().join(", ")}`);
    if (changed.length > 0) detailParts.push(`Changed: ${changed.sort().join(", ")}`);
    if (added.length > 0) detailParts.push(`Added: ${added.sort().join(", ")}`);

    const isBreaking = removed.length > 0 || changed.length > 0;
    const title = isBreaking
      ? `Public API breaking change in ${file.path}`
      : `Public API export added in ${file.path}`;

    byTitle.set(title, {
      kind: "public-api",
      severity: isBreaking ? "high" : "medium",
      title,
      detail: detailParts.join("; "),
      evidence: [{ path: file.path }],
    });
  }

  return [...byTitle.keys()].sort().map((title) => classifyRisk(byTitle.get(title) as RiskDraft));
}
