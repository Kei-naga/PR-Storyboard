import type {
  ConstraintArea,
  DeterministicRiskKind,
  FactRiskSignal,
  PrFile,
} from "../schemas/index.js";
import { DEFAULT_FILE_ROLES, type FileRoles } from "./file-roles.js";
import { createGlobMatcher } from "./glob.js";

/** A risk signal before it is placed among the specification and constraint changes. */
export type RiskDraft = Unplaced<FactRiskSignal>;

// Distributes over the kinds; a plain Omit would keep only the fields they all share.
type Unplaced<S> = S extends unknown ? Omit<S, "constraint" | "hardToReverse"> : never;

const AREA_BY_KIND: Partial<Record<DeterministicRiskKind, ConstraintArea>> = {
  "public-api": "public-api",
  "db-migration": "data-structure",
  "schema-definition": "data-structure",
  "config-env": "config",
  "auth-permission": "permission",
  "dependency-new": "dependency",
  "dependency-major": "dependency",
  "ci-deploy": "ci-deploy",
  "module-dependency-new": "architecture",
};

// High means a published contract changed: an interface definition lost a part, or a declared
// public API file changed its exports (ADR-0025). Callers depend on it once it ships, so a revert
// breaks them again. A migration changes data a revert leaves.
const isHardToReverse = ({ kind, severity }: RiskDraft): boolean =>
  kind === "db-migration" ||
  ((kind === "public-api" || kind === "schema-definition") && severity === "high");

export function classifyRisk(draft: RiskDraft): FactRiskSignal {
  const constraint = AREA_BY_KIND[draft.kind];
  return {
    ...draft,
    ...(constraint !== undefined ? { constraint } : {}),
    hardToReverse: isHardToReverse(draft),
  };
}

const isInterfaceDefinitionPath = createGlobMatcher([
  "*.proto",
  "*.graphql",
  "*.gql",
  "*.avsc",
  "*.schema.json",
  "openapi.yaml",
  "openapi.yml",
  "openapi.json",
  "swagger.yaml",
  "swagger.yml",
  "swagger.json",
]);

export function detectSchemaDefinitionChange(
  file: PrFile,
  roles: FileRoles = DEFAULT_FILE_ROLES,
): RiskDraft | undefined {
  if (!isInterfaceDefinitionPath(file.path) || roles.isTestPath(file.path)) {
    return undefined;
  }
  return {
    kind: "schema-definition",
    severity: file.deletions > 0 ? "high" : "medium",
    path: file.path,
    evidence: [{ path: file.path }],
  };
}
