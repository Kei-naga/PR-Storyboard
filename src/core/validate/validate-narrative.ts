import {
  type EvidenceRef,
  type FactFile,
  type Facts,
  type Narrative,
  NarrativeSchema,
} from "../schemas/index.js";

export type ValidationIssueCode =
  | "SCHEMA_INVALID"
  | "EVIDENCE_PATH_NOT_FOUND"
  | "EVIDENCE_LINE_OUT_OF_RANGE"
  | "VERIFICATION_NOT_A_TEST_FILE"
  | "VERIFICATION_LINES_ON_UNCHANGED_FILE"
  | "STARTING_POINT_REQUIRED"
  | "STARTING_POINT_PATH_NOT_FOUND"
  | "STARTING_POINT_NOISE_FILE"
  | "STARTING_POINT_DUPLICATE_PATH"
  | "FILE_SUMMARY_PATH_NOT_FOUND"
  | "FILE_SUMMARY_DUPLICATE_PATH"
  | "FILE_SUMMARY_MISSING_INCLUDED"
  | "BEHAVIOR_FLOW_DUPLICATE_NODE_ID"
  | "BEHAVIOR_FLOW_UNKNOWN_EDGE_NODE";

export interface ValidationIssue {
  code: ValidationIssueCode;
  path: string;
  message: string;
}

export type ValidateNarrativeResult =
  | { ok: true; value: Narrative }
  | { ok: false; issues: Array<ValidationIssue> };

function formatSchemaPath(segments: ReadonlyArray<PropertyKey>): string {
  if (segments.length === 0) {
    return "$";
  }
  let formatted = "";
  for (const segment of segments) {
    if (typeof segment === "number") {
      formatted += `[${segment}]`;
    } else {
      const key = String(segment);
      formatted = formatted.length === 0 ? key : `${formatted}.${key}`;
    }
  }
  return formatted;
}

function validateLines(
  ref: EvidenceRef,
  file: FactFile,
  itemPath: string,
  issues: Array<ValidationIssue>,
): void {
  if (ref.startLine === undefined && ref.endLine === undefined) {
    return;
  }
  // Missing startLine yields NaN, so `startLine <= endLine` evaluates to false without a redundant branch.
  const startLine = ref.startLine ?? Number.NaN;
  const endLine = ref.endLine ?? startLine;
  const overlapsChangedLines =
    startLine <= endLine &&
    file.changedLineRanges.some((range) => startLine <= range.end && endLine >= range.start);
  if (!overlapsChangedLines) {
    issues.push({
      code: "EVIDENCE_LINE_OUT_OF_RANGE",
      path: itemPath,
      message: `Evidence line range for "${ref.path}" is invalid or outside changed line ranges.`,
    });
  }
}

function validateEvidenceList(
  refs: ReadonlyArray<EvidenceRef>,
  prefix: string,
  filesByPath: ReadonlyMap<string, FactFile>,
  issues: Array<ValidationIssue>,
): void {
  for (const [index, ref] of refs.entries()) {
    const itemPath = `${prefix}[${index}]`;
    const file = filesByPath.get(ref.path);
    if (file === undefined) {
      issues.push({
        code: "EVIDENCE_PATH_NOT_FOUND",
        path: `${itemPath}.path`,
        message: `Referenced file "${ref.path}" does not exist in facts.files.`,
      });
      continue;
    }
    validateLines(ref, file, itemPath, issues);
  }
}

// Verification may cite a test the PR never touched (ADR-0016). Such a file has no hunk, so it is
// cited by path alone; a test the PR changed keeps the usual line rule.
function validateVerificationEvidence(
  refs: ReadonlyArray<EvidenceRef>,
  prefix: string,
  filesByPath: ReadonlyMap<string, FactFile>,
  verificationFiles: ReadonlySet<string>,
  issues: Array<ValidationIssue>,
): void {
  for (const [index, ref] of refs.entries()) {
    const itemPath = `${prefix}[${index}]`;
    if (!verificationFiles.has(ref.path)) {
      issues.push({
        code: "VERIFICATION_NOT_A_TEST_FILE",
        path: `${itemPath}.path`,
        message: `Verification "${ref.path}" is not a test file present at head (facts.verificationFiles).`,
      });
      continue;
    }
    const file = filesByPath.get(ref.path);
    if (file !== undefined) {
      validateLines(ref, file, itemPath, issues);
    } else if (ref.startLine !== undefined || ref.endLine !== undefined) {
      issues.push({
        code: "VERIFICATION_LINES_ON_UNCHANGED_FILE",
        path: itemPath,
        message: `Verification "${ref.path}" is not changed by this PR, so cite it without line numbers.`,
      });
    }
  }
}

export function validateNarrative(input: unknown, facts: Facts): ValidateNarrativeResult {
  const parsed = NarrativeSchema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      issues: parsed.error.issues.map((issue) => ({
        code: "SCHEMA_INVALID",
        path: formatSchemaPath(issue.path),
        message: issue.message,
      })),
    };
  }

  const narrative = parsed.data;
  const filesByPath = new Map<string, FactFile>();
  const includedFiles: Array<FactFile> = [];
  for (const file of facts.files) {
    filesByPath.set(file.path, file);
    if (file.classification === "included") {
      includedFiles.push(file);
    }
  }

  const verificationFiles = new Set(facts.verificationFiles);
  const issues: Array<ValidationIssue> = [];

  validateEvidenceList(narrative.summary.evidence, "summary.evidence", filesByPath, issues);

  for (const [index, item] of narrative.asIsToBe.entries()) {
    validateEvidenceList(item.evidence, `asIsToBe[${index}].evidence`, filesByPath, issues);
    if (item.verification.status === "covered") {
      validateVerificationEvidence(
        item.verification.evidence,
        `asIsToBe[${index}].verification.evidence`,
        filesByPath,
        verificationFiles,
        issues,
      );
    }
  }

  for (const [index, change] of narrative.discrepancies.unexplainedChanges.entries()) {
    validateEvidenceList(
      change.evidence,
      `discrepancies.unexplainedChanges[${index}].evidence`,
      filesByPath,
      issues,
    );
  }

  for (const [index, claim] of narrative.discrepancies.unimplementedClaims.entries()) {
    validateEvidenceList(
      claim.evidence,
      `discrepancies.unimplementedClaims[${index}].evidence`,
      filesByPath,
      issues,
    );
  }

  if (includedFiles.length > 0 && narrative.readingGuide.startingPoints.length === 0) {
    issues.push({
      code: "STARTING_POINT_REQUIRED",
      path: "readingGuide.startingPoints",
      message: "At least one included file must be listed in readingGuide.startingPoints.",
    });
  }

  const seenStartingPoints = new Set<string>();
  for (const [index, item] of narrative.readingGuide.startingPoints.entries()) {
    const pathField = `readingGuide.startingPoints[${index}].path`;
    const file = filesByPath.get(item.path);
    if (file === undefined) {
      issues.push({
        code: "STARTING_POINT_PATH_NOT_FOUND",
        path: pathField,
        message: `Starting point "${item.path}" does not exist in facts.files.`,
      });
    } else if (file.classification === "noise") {
      issues.push({
        code: "STARTING_POINT_NOISE_FILE",
        path: pathField,
        message: `Starting point "${item.path}" is classified as noise and must not be a starting point.`,
      });
    }

    if (seenStartingPoints.has(item.path)) {
      issues.push({
        code: "STARTING_POINT_DUPLICATE_PATH",
        path: pathField,
        message: `Duplicate starting point "${item.path}".`,
      });
    } else {
      seenStartingPoints.add(item.path);
    }

    if (item.evidence !== undefined) {
      validateEvidenceList(
        item.evidence,
        `readingGuide.startingPoints[${index}].evidence`,
        filesByPath,
        issues,
      );
    }
  }

  const seenSummaries = new Set<string>();
  for (const [index, item] of narrative.readingGuide.fileSummaries.entries()) {
    const pathField = `readingGuide.fileSummaries[${index}].path`;
    if (!filesByPath.has(item.path)) {
      issues.push({
        code: "FILE_SUMMARY_PATH_NOT_FOUND",
        path: pathField,
        message: `fileSummaries path "${item.path}" does not exist in facts.files.`,
      });
    }
    if (seenSummaries.has(item.path)) {
      issues.push({
        code: "FILE_SUMMARY_DUPLICATE_PATH",
        path: pathField,
        message: `Duplicate fileSummaries path "${item.path}".`,
      });
    } else {
      seenSummaries.add(item.path);
    }
  }

  for (const file of includedFiles) {
    if (!seenSummaries.has(file.path)) {
      issues.push({
        code: "FILE_SUMMARY_MISSING_INCLUDED",
        path: "readingGuide.fileSummaries",
        message: `Included file "${file.path}" is missing from readingGuide.fileSummaries.`,
      });
    }
  }

  for (const [index, risk] of narrative.risks.entries()) {
    validateEvidenceList(risk.evidence, `risks[${index}].evidence`, filesByPath, issues);
  }

  if (narrative.behaviorFlow !== undefined) {
    const seenNodeIds = new Set<string>();
    for (const [index, node] of narrative.behaviorFlow.nodes.entries()) {
      if (seenNodeIds.has(node.id)) {
        issues.push({
          code: "BEHAVIOR_FLOW_DUPLICATE_NODE_ID",
          path: `behaviorFlow.nodes[${index}].id`,
          message: `Duplicate behaviorFlow node id "${node.id}".`,
        });
      } else {
        seenNodeIds.add(node.id);
      }
      if (node.evidence !== undefined) {
        validateEvidenceList(
          node.evidence,
          `behaviorFlow.nodes[${index}].evidence`,
          filesByPath,
          issues,
        );
      }
    }

    for (const [index, edge] of narrative.behaviorFlow.edges.entries()) {
      if (!seenNodeIds.has(edge.from)) {
        issues.push({
          code: "BEHAVIOR_FLOW_UNKNOWN_EDGE_NODE",
          path: `behaviorFlow.edges[${index}].from`,
          message: `behaviorFlow edge source "${edge.from}" does not match any declared node id.`,
        });
      }
      if (!seenNodeIds.has(edge.to)) {
        issues.push({
          code: "BEHAVIOR_FLOW_UNKNOWN_EDGE_NODE",
          path: `behaviorFlow.edges[${index}].to`,
          message: `behaviorFlow edge target "${edge.to}" does not match any declared node id.`,
        });
      }
    }
  }

  if (issues.length > 0) {
    return { ok: false, issues };
  }

  return { ok: true, value: narrative };
}
