import type { FactRiskSignal } from "../schemas/index.js";
import type { CodeParser } from "./code-parser.js";
import { classifyRisk, type RiskDraft } from "./constraint-signals.js";
import { normalizeRepoPath, type RepoFileSnapshot } from "./dependency-graph.js";
import { isDocPath, isTestPath } from "./file-roles.js";
import type { FileContentPair } from "./public-api.js";

export function detectOverEngineeringSignals(
  repoFiles: ReadonlyArray<RepoFileSnapshot>,
  changedFiles: ReadonlyArray<FileContentPair>,
  parser: CodeParser,
): Array<FactRiskSignal> {
  const implByTarget = new Map<string, Set<string>>();
  for (const file of repoFiles) {
    const path = normalizeRepoPath(file.path);
    for (const impl of parser.parse(path, file.content).implementations) {
      let set = implByTarget.get(impl.targetName);
      if (set === undefined) {
        set = new Set<string>();
        implByTarget.set(impl.targetName, set);
      }
      set.add(`${path}:${impl.implementorName}`);
    }
  }

  const byTitle = new Map<string, RiskDraft>();

  for (const file of changedFiles) {
    if (file.headContent === undefined) {
      continue;
    }
    if (file.status !== "added" && file.baseContent === undefined) {
      continue;
    }
    const normalizedPath = normalizeRepoPath(file.path);
    if (isTestPath(normalizedPath) || isDocPath(normalizedPath)) {
      continue;
    }

    const baseParsed = parser.parse(normalizedPath, file.baseContent ?? "");
    const headParsed = parser.parse(normalizedPath, file.headContent);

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
  }

  return [...byTitle.keys()].sort().map((title) => classifyRisk(byTitle.get(title) as RiskDraft));
}
