import type { FactRiskSignal } from "../schemas/index.js";
import type { CodeParser } from "./code-parser.js";
import { classifyRisk, type RiskDraft } from "./constraint-signals.js";
import { normalizeRepoPath, type RepoFileSnapshot } from "./dependency-graph.js";
import { DEFAULT_FILE_ROLES, type FileRoles } from "./file-roles.js";
import type { FileContentPair } from "./public-api.js";
import { orderRisks } from "./risk-order.js";

interface Implementation {
  path: string;
  name: string;
}

export function detectOverEngineeringSignals(
  repoFiles: ReadonlyArray<RepoFileSnapshot>,
  changedFiles: ReadonlyArray<FileContentPair>,
  parser: CodeParser,
  roles: FileRoles = DEFAULT_FILE_ROLES,
): Array<FactRiskSignal> {
  const implByTarget = new Map<string, Map<string, Implementation>>();
  for (const file of repoFiles) {
    const path = normalizeRepoPath(file.path);
    for (const impl of parser.parse(path, file.content).implementations) {
      const name = impl.implementorName;
      let impls = implByTarget.get(impl.targetName);
      if (impls === undefined) {
        impls = new Map();
        implByTarget.set(impl.targetName, impls);
      }
      impls.set(`${path}:${name}`, { path, name });
    }
  }

  const risks: Array<RiskDraft> = [];

  for (const file of changedFiles) {
    if (file.headContent === undefined) {
      continue;
    }
    if (file.status !== "added" && file.baseContent === undefined) {
      continue;
    }
    const normalizedPath = normalizeRepoPath(file.path);
    if (!roles.isPlainPath(normalizedPath)) {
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
        risks.push({
          kind: "over-engineering",
          severity: "low",
          path: file.path,
          name: abs.name,
          abstraction: abs.kind,
          implementation: [...impls.values()][0] as Implementation,
          evidence: [{ path: file.path }],
        });
      }
    }
  }

  return orderRisks(risks).map(classifyRisk);
}
