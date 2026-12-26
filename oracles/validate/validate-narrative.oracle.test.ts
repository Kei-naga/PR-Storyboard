/**
 * This oracle owns `validateNarrative`'s promise of total, deterministic, schema-and-grounding
 * validation of AI-generated narratives against deterministic `Facts`, checked on the structured
 * `{ ok: true, value } | { ok: false, issues }` result returned by `validateNarrative(input, facts)`.
 * It owns `src/core/validate/validate-narrative.ts`.
 *
 * ```ts
 * validateNarrative(validNarrative, facts)
 * // → { ok: true, value: validNarrative } (never throws on any unknown input)
 *
 * validateNarrative({ schemaVersion: 99 }, facts)
 * // → { ok: false, issues: [{ code: "SCHEMA_INVALID", path, message }, ...] }
 *
 * validateNarrative(narrativeWithUnknownPathOrOutOfRangeLine, facts)
 * // → { ok: false, issues: [{ code: "EVIDENCE_PATH_NOT_FOUND" | "EVIDENCE_LINE_OUT_OF_RANGE", path, message }, ...] }
 *
 * validateNarrative(narrativeWithNoiseStartingPointOrMissingSummary, facts)
 * // → { ok: false, issues: [{ code: "STARTING_POINT_NOISE_FILE" | "FILE_SUMMARY_MISSING_INCLUDED", path, message }, ...] }
 *
 * validateNarrative(narrativeCoveredByUnchangedTest("tests/session.test.ts"), facts)
 * // → { ok: true, value } when facts.verificationFiles lists it, even though facts.files does not
 * ```
 *
 * An AI model can emit structurally valid JSON that still hallucinates file paths, cites line
 * numbers outside the diff or on deleted files, nominates noise lockfiles in `startingPoints`,
 * omits changed code files from `fileSummaries`, or drops required sections. Checking only Zod
 * schemas lets fabricated evidence reach the board; throwing exceptions on malformed payloads
 * breaks the MCP retry loop that feeds structured errors back to the AI.
 *
 * Why may a behavior change cite `tests/session.test.ts` as its verification when the PR never
 * touched it, but not `src/session.ts`, which the PR did change, and not a test the PR deleted?
 * Verification evidence is the one site that reaches past the diff: it names files in
 * `facts.verificationFiles`, the test files present at head. A production file is never
 * verification, a deleted test is no longer at head, and a file the PR did not change has no hunk,
 * so it is cited by path alone.
 *
 * Four checks govern validation: schema parsing against `NarrativeSchema` (version `2`, required
 * non-empty sections including `summary.headline`, `asIsToBe`, and each comparison's
 * `verification`, which is `uncovered` or `covered` with at least one evidence ref, optional
 * structured `behaviorFlow`, a `startingPoints` cap of 5, strict object keys), evidence grounding
 * across all seven evidence sites (`summary`, `asIsToBe`, `discrepancies.unexplainedChanges`,
 * `discrepancies.unimplementedClaims`, `startingPoints`, `risks`, `behaviorFlow.nodes`) checking
 * file existence and closed-interval overlap with `changedLineRanges`, verification grounding
 * (the verification set, and lines only on changed files), and structural integrity
 * (`startingPoints` required when included files exist, unique, non-noise; `fileSummaries`
 * existing, unique, covering every included file; `behaviorFlow` node IDs unique and edge
 * endpoints resolving to declared node IDs).
 *
 * For every unknown input value and every valid `Facts` object, `validateNarrative(input, facts)`
 * returns a structured `{ ok: true, value } | { ok: false, issues }` result without throwing
 * (docs/adr/0003-untrusted-ai-output.md; docs/adr/0008-manual-generation-via-mcp.md; Decision by Kei-naga (GitHub Kei-naga), 2026-12-11).
 *
 * For every schemaVersion 2 `Narrative` whose evidence resolves to existing files (overlapping
 * `changedLineRanges` when lines are given), whose covered verifications cite only files in
 * `facts.verificationFiles` with lines only on files the PR changed, whose `startingPoints`
 * selects 1..5 unique included files (or 0 when no included files exist), and whose
 * `fileSummaries` uniquely covers every included file, `validateNarrative(input, facts)` returns
 * `{ ok: true, value }` equal to the input (docs/adr/0002-board-checks-behavior-against-purpose.md;
 * docs/adr/0016-mapping-behavior-to-verification.md; Issue #45).
 *
 * For every input violating `NarrativeSchema` (including a schemaVersion other than 2, a missing
 * `verification`, a covered one without evidence, an uncovered one with evidence, and the legacy
 * keys `mustRead`, `undocumentedChanges`, and `flowDiagram`), `validateNarrative(input, facts)`
 * returns `{ ok: false, issues }` with actionable `SCHEMA_INVALID` issues identifying the failing
 * field path (docs/adr/0003-untrusted-ai-output.md; Issue #45).
 *
 * For every schema-valid `Narrative` with ungrounded references, `validateNarrative(input, facts)`
 * returns `{ ok: false, issues }` reporting every violation with its code and field path,
 * including `VERIFICATION_NOT_A_TEST_FILE` for a verification path outside
 * `facts.verificationFiles` and `VERIFICATION_LINES_ON_UNCHANGED_FILE` for lines on a file the PR
 * did not change (docs/CONCEPT.md §5.2; docs/adr/0003-untrusted-ai-output.md;
 * docs/adr/0016-mapping-behavior-to-verification.md; Issue #45).
 *
 * For every input and `Facts`, `validateNarrative(input, facts)` is deterministic across repeated
 * calls, and its `ok` verdict and issue `{ code, path }` multiset are invariant under any
 * permutation of `facts.files` and of `facts.verificationFiles` (docs/adr/0010-test-strategy.md;
 * Decision by Kei-naga (GitHub Kei-naga), 2026-12-11).
 *
 * The model derives expected verdicts and exact `{ code, path }` issue lists directly from pure
 * descriptor plans without importing Zod schemas or production validation code. Constructed
 * histories cover every schema defect class, every grounding violation across all seven evidence
 * sites and the verification site, `behaviorFlow` duplicate node IDs and unknown edge endpoints,
 * closed-interval line boundaries (`start`, `end`, `start - 1`, `end + 1`, single-line, `endLine`
 * without `startLine`, inverted range, empty `changedLineRanges`), verifications by changed,
 * unchanged, and both kinds of tests, noise-only PRs, multi-topic `asIsToBe` contrasts with
 * optional `actor`, and permutations of both file lists. Drivers record only plain JSON-safe data.
 *
 * Limits: Valid `Facts` inputs with up to 6 included files, 3 noise files, 2 changed and 3
 * unchanged test files, positive integer line numbers up to 500, and schemaVersion 2. Which head
 * files are verification files belongs to `analyze`; SVG layout and escaping of `behaviorFlow`
 * belong to `render`.
 */

import { differs, type Observation, oracleProperty, pass, violation } from "@tanstack/oracles";
import fc from "fast-check";
import type { EvidenceRef, FactFile, Facts } from "../../src/core/schemas/index.js";
import { validateNarrative } from "../../src/core/validate/validate-narrative.js";

type OracleVerification =
  | { status: "covered"; evidence: Array<EvidenceRef> }
  | { status: "uncovered" };

type OracleAsIsToBeItem = {
  topic: string;
  actor?: string;
  asIs: string;
  toBe: string;
  evidence: Array<EvidenceRef>;
  verification: OracleVerification;
};

type OracleBehaviorFlowStatus = "unchanged" | "added" | "changed" | "removed";

type OracleBehaviorFlowNode = {
  id: string;
  label: string;
  detail?: string;
  status: OracleBehaviorFlowStatus;
  evidence?: Array<EvidenceRef>;
};

type OracleBehaviorFlowEdge = {
  from: string;
  to: string;
  label?: string;
  status?: OracleBehaviorFlowStatus;
};

type OracleBehaviorFlow = {
  kind: "flow" | "state" | "sequence";
  title: string;
  nodes: Array<OracleBehaviorFlowNode>;
  edges: Array<OracleBehaviorFlowEdge>;
};

type OracleNarrative = {
  schemaVersion: 2;
  summary: {
    headline: string;
    why: string;
    approach: string;
    what: string;
    userImpact: {
      hasImpact: boolean;
      description: string;
    };
    evidence: Array<EvidenceRef>;
  };
  asIsToBe: Array<OracleAsIsToBeItem>;
  discrepancies: {
    unexplainedChanges: Array<{
      description: string;
      evidence: Array<EvidenceRef>;
    }>;
    unimplementedClaims: Array<{
      description: string;
      evidence: Array<EvidenceRef>;
    }>;
  };
  readingGuide: {
    startingPoints: Array<{
      path: string;
      reason: string;
      evidence?: Array<EvidenceRef>;
    }>;
    fileSummaries: Array<{
      path: string;
      summary: string;
    }>;
  };
  risks: Array<{
    kind:
      | "missing-test-for-behavior-change"
      | "over-engineering"
      | "breaking-change"
      | "security"
      | "performance"
      | "other";
    severity: "high" | "medium" | "low";
    title: string;
    detail: string;
    evidence: Array<EvidenceRef>;
  }>;
  behaviorFlow?: OracleBehaviorFlow;
};

const AUTHORITY_NO_THROW =
  "docs/adr/0003-untrusted-ai-output.md; docs/adr/0008-manual-generation-via-mcp.md; Decision by Kei-naga (GitHub Kei-naga), 2026-12-11: validateNarrative never throws on arbitrary untrusted inputs and always returns a structured result";
// The schemaVersion 2 decision: each behavior change carries an uncovered or covered verification,
// covered evidence names test files present at head, lines only on files the PR changed, and the
// reading guide and discrepancies take the names ADR-0002 gives them.
const SCHEMA_V2_DECISION =
  "docs/adr/0002-board-checks-behavior-against-purpose.md; docs/adr/0016-mapping-behavior-to-verification.md; Issue #45; Decision by Kei-naga (GitHub Kei-naga), 2026-12-17: schemaVersion 2 gives every asIsToBe a verification that is uncovered or covered by at least one evidence ref naming a file in facts.verificationFiles, with line numbers only on files the PR changed; mustRead becomes startingPoints and undocumentedChanges becomes unexplainedChanges";
const AUTHORITY_VALID = `docs/adr/0003-untrusted-ai-output.md; docs/adr/0008-manual-generation-via-mcp.md; Issue #25; Issue #26; Decision by Kei-naga (GitHub Kei-naga), 2026-12-12: valid narratives with summary.headline, grounded evidence across summary, required asIsToBe (with optional actor), discrepancies, starting points, risks, and optional structured behaviorFlow (unique node IDs and valid edge endpoints), 1..5 unique included starting points (0 for noise-only PRs), and complete included fileSummaries are accepted losslessly; ${SCHEMA_V2_DECISION}`;
const AUTHORITY_SCHEMA = `docs/adr/0003-untrusted-ai-output.md; docs/adr/0008-manual-generation-via-mcp.md; Issue #25; Issue #26; Decision by Kei-naga (GitHub Kei-naga), 2026-12-12: schema violations and missing required sections (including summary.headline, asIsToBe, and invalid behaviorFlow shapes/bounds) are rejected with actionable SCHEMA_INVALID issues; ${SCHEMA_V2_DECISION}`;
const AUTHORITY_GROUNDING = `docs/CONCEPT.md §5.2; docs/adr/0003-untrusted-ai-output.md; docs/adr/0008-manual-generation-via-mcp.md; Issue #25; Issue #26; Decision by Kei-naga (GitHub Kei-naga), 2026-12-12: all evidence refs across all seven sites (including asIsToBe and behaviorFlow.nodes) must point to existing facts files and overlap changedLineRanges when lines are given; starting points, fileSummaries, and behaviorFlow node/edge references must satisfy inclusion, uniqueness, and completeness rules; ${SCHEMA_V2_DECISION}`;
const AUTHORITY_DETERMINISM =
  "docs/adr/0010-test-strategy.md; Decision by Kei-naga (GitHub Kei-naga), 2026-12-11: validateNarrative is deterministic and invariant to facts.files ordering; Issue #45; Decision by Kei-naga (GitHub Kei-naga), 2026-12-17: and to facts.verificationFiles ordering";

type LinePlacementKind =
  | "file-only"
  | "single-start-line"
  | "exact-range"
  | "touch-start"
  | "touch-end"
  | "inner-subrange";

interface FileSpec {
  id: number;
  rangeStart: number;
  rangeSpan: number;
  hasSecondRange: boolean;
  emptyRanges: boolean;
}

/**
 * Which tests a comparison cites as its verification: none, a test the PR changed, a test present
 * at head that the PR did not touch, or one of each.
 */
type VerificationMode = "uncovered" | "changed" | "unchanged" | "both";

interface ValidScenarioPlan {
  includedFiles: ReadonlyArray<FileSpec>;
  noiseFiles: ReadonlyArray<FileSpec>;
  /** Test files the PR touches; `emptyRanges` makes one a deleted test, which is not at head. */
  changedTests: ReadonlyArray<FileSpec>;
  /** Test files present at head that the PR does not touch: in `verificationFiles` only. */
  unchangedTestCount: number;
  verificationModes: ReadonlyArray<VerificationMode>;
  startingPointCount: number;
  asIsToBeCount: number;
  summaryLinePlacement: LinePlacementKind;
  includeUnexplained: boolean;
  includeUnimplementedEmptyEvidence: boolean;
  includeUnimplementedWithEvidence: boolean;
  includeStartingPointEvidence: boolean;
  includeRisk: boolean;
  includeNoiseInFileSummaries: boolean;
  includeAsIsToBeActor: boolean;
  includeBehaviorFlow: boolean;
}

type UnknownInputKind =
  | "null"
  | "undefined"
  | "number"
  | "string"
  | "boolean"
  | "array"
  | "empty-object"
  | "valid-narrative";

interface NoThrowPlan {
  inputKind: UnknownInputKind;
  validScenario: ValidScenarioPlan;
}

type SchemaDefectKind =
  | "non-object-null"
  | "non-object-array"
  | "non-object-string"
  | "wrong-schema-version"
  | "missing-summary"
  | "missing-as-is-to-be"
  | "empty-as-is-to-be"
  | "whitespace-as-is-to-be-topic"
  | "whitespace-as-is-to-be-as-is"
  | "whitespace-as-is-to-be-to-be"
  | "empty-as-is-to-be-evidence"
  | "extra-as-is-to-be-field"
  | "missing-verification"
  | "covered-without-evidence"
  | "unknown-verification-status"
  | "uncovered-with-evidence"
  | "missing-discrepancies"
  | "missing-reading-guide"
  | "missing-risks"
  | "whitespace-why"
  | "missing-summary-headline"
  | "whitespace-summary-headline"
  | "whitespace-as-is-to-be-actor"
  | "legacy-flow-diagram-field"
  | "legacy-must-read-field"
  | "legacy-undocumented-changes-field"
  | "behavior-flow-too-few-nodes"
  | "behavior-flow-invalid-node-id"
  | "behavior-flow-empty-edges"
  | "empty-summary-evidence"
  | "empty-unexplained-evidence"
  | "empty-risk-evidence"
  | "too-many-starting-points"
  | "extra-unknown-field"
  | "zero-start-line"
  | "float-end-line";

interface SchemaDefectPlan {
  base: ValidScenarioPlan;
  defect: SchemaDefectKind;
}

type GroundingDefectKind =
  | "summary-unknown-path"
  | "summary-line-before-range"
  | "summary-line-after-range"
  | "summary-line-inverted"
  | "summary-endline-without-startline"
  | "summary-line-on-empty-ranges"
  | "as-is-to-be-unknown-path"
  | "as-is-to-be-line-out-of-range"
  | "verification-unknown-path"
  | "verification-production-file"
  | "verification-deleted-test"
  | "verification-start-line-on-unchanged-test"
  | "verification-end-line-on-unchanged-test"
  | "verification-line-out-of-range"
  | "unexplained-unknown-path"
  | "unexplained-line-out-of-range"
  | "unimplemented-unknown-path"
  | "unimplemented-line-out-of-range"
  | "starting-point-evidence-unknown-path"
  | "starting-point-evidence-line-out-of-range"
  | "risk-unknown-path"
  | "risk-line-out-of-range"
  | "starting-point-required"
  | "starting-point-unknown-path"
  | "starting-point-noise-file"
  | "starting-point-duplicate-path"
  | "file-summary-unknown-path"
  | "file-summary-duplicate-path"
  | "file-summary-missing-included"
  | "behavior-flow-duplicate-node-id"
  | "behavior-flow-unknown-edge-from"
  | "behavior-flow-unknown-edge-to"
  | "behavior-flow-node-evidence-unknown-path"
  | "behavior-flow-node-evidence-line-out-of-range";

interface GroundingDefectPlan {
  base: ValidScenarioPlan;
  defects: ReadonlyArray<GroundingDefectKind>;
}

type PermutationMode = "reverse" | "rotate";

interface PermutationPlan {
  scenarioKind: "valid" | "schema-defect" | "grounding-defect";
  valid: ValidScenarioPlan;
  schemaDefect: SchemaDefectKind;
  groundingDefect: GroundingDefectKind;
  permutation: PermutationMode;
}

const fileSpecArbitrary: fc.Arbitrary<FileSpec> = fc.record({
  id: fc.integer({ min: 1, max: 50 }),
  rangeStart: fc.integer({ min: 5, max: 200 }),
  rangeSpan: fc.integer({ min: 1, max: 30 }),
  hasSecondRange: fc.boolean(),
  emptyRanges: fc.boolean(),
});

const linePlacementArbitrary: fc.Arbitrary<LinePlacementKind> = fc.constantFrom(
  "file-only" as const,
  "single-start-line" as const,
  "exact-range" as const,
  "touch-start" as const,
  "touch-end" as const,
  "inner-subrange" as const,
);

const verificationModeArbitrary: fc.Arbitrary<VerificationMode> = fc.constantFrom(
  "uncovered" as const,
  "changed" as const,
  "unchanged" as const,
  "both" as const,
);

const validScenarioArbitrary: fc.Arbitrary<ValidScenarioPlan> = fc.record({
  includedFiles: fc.array(fileSpecArbitrary, { minLength: 0, maxLength: 6 }),
  noiseFiles: fc.array(fileSpecArbitrary, { minLength: 1, maxLength: 3 }),
  changedTests: fc.array(fileSpecArbitrary, { minLength: 0, maxLength: 2 }),
  unchangedTestCount: fc.integer({ min: 0, max: 3 }),
  verificationModes: fc.array(verificationModeArbitrary, { minLength: 1, maxLength: 3 }),
  startingPointCount: fc.integer({ min: 1, max: 5 }),
  asIsToBeCount: fc.integer({ min: 1, max: 3 }),
  summaryLinePlacement: linePlacementArbitrary,
  includeUnexplained: fc.boolean(),
  includeUnimplementedEmptyEvidence: fc.boolean(),
  includeUnimplementedWithEvidence: fc.boolean(),
  includeStartingPointEvidence: fc.boolean(),
  includeRisk: fc.boolean(),
  includeNoiseInFileSummaries: fc.boolean(),
  includeAsIsToBeActor: fc.boolean(),
  includeBehaviorFlow: fc.boolean(),
});

const noThrowPlanArbitrary: fc.Arbitrary<NoThrowPlan> = fc.record({
  inputKind: fc.constantFrom(
    "null" as const,
    "undefined" as const,
    "number" as const,
    "string" as const,
    "boolean" as const,
    "array" as const,
    "empty-object" as const,
    "valid-narrative" as const,
  ),
  validScenario: validScenarioArbitrary,
});

const schemaDefectKindArbitrary: fc.Arbitrary<SchemaDefectKind> = fc.constantFrom(
  "non-object-null" as const,
  "non-object-array" as const,
  "non-object-string" as const,
  "wrong-schema-version" as const,
  "missing-summary" as const,
  "missing-as-is-to-be" as const,
  "empty-as-is-to-be" as const,
  "whitespace-as-is-to-be-topic" as const,
  "whitespace-as-is-to-be-as-is" as const,
  "whitespace-as-is-to-be-to-be" as const,
  "empty-as-is-to-be-evidence" as const,
  "extra-as-is-to-be-field" as const,
  "missing-verification" as const,
  "covered-without-evidence" as const,
  "unknown-verification-status" as const,
  "uncovered-with-evidence" as const,
  "missing-discrepancies" as const,
  "missing-reading-guide" as const,
  "missing-risks" as const,
  "whitespace-why" as const,
  "missing-summary-headline" as const,
  "whitespace-summary-headline" as const,
  "whitespace-as-is-to-be-actor" as const,
  "legacy-flow-diagram-field" as const,
  "legacy-must-read-field" as const,
  "legacy-undocumented-changes-field" as const,
  "behavior-flow-too-few-nodes" as const,
  "behavior-flow-invalid-node-id" as const,
  "behavior-flow-empty-edges" as const,
  "empty-summary-evidence" as const,
  "empty-unexplained-evidence" as const,
  "empty-risk-evidence" as const,
  "too-many-starting-points" as const,
  "extra-unknown-field" as const,
  "zero-start-line" as const,
  "float-end-line" as const,
);

const schemaDefectPlanArbitrary: fc.Arbitrary<SchemaDefectPlan> = fc.record({
  base: validScenarioArbitrary,
  defect: schemaDefectKindArbitrary,
});

const groundingDefectKindArbitrary: fc.Arbitrary<GroundingDefectKind> = fc.constantFrom(
  "summary-unknown-path" as const,
  "summary-line-before-range" as const,
  "summary-line-after-range" as const,
  "summary-line-inverted" as const,
  "summary-endline-without-startline" as const,
  "summary-line-on-empty-ranges" as const,
  "as-is-to-be-unknown-path" as const,
  "as-is-to-be-line-out-of-range" as const,
  "verification-unknown-path" as const,
  "verification-production-file" as const,
  "verification-deleted-test" as const,
  "verification-start-line-on-unchanged-test" as const,
  "verification-end-line-on-unchanged-test" as const,
  "verification-line-out-of-range" as const,
  "unexplained-unknown-path" as const,
  "unexplained-line-out-of-range" as const,
  "unimplemented-unknown-path" as const,
  "unimplemented-line-out-of-range" as const,
  "starting-point-evidence-unknown-path" as const,
  "starting-point-evidence-line-out-of-range" as const,
  "risk-unknown-path" as const,
  "risk-line-out-of-range" as const,
  "starting-point-required" as const,
  "starting-point-unknown-path" as const,
  "starting-point-noise-file" as const,
  "starting-point-duplicate-path" as const,
  "file-summary-unknown-path" as const,
  "file-summary-duplicate-path" as const,
  "file-summary-missing-included" as const,
  "behavior-flow-duplicate-node-id" as const,
  "behavior-flow-unknown-edge-from" as const,
  "behavior-flow-unknown-edge-to" as const,
  "behavior-flow-node-evidence-unknown-path" as const,
  "behavior-flow-node-evidence-line-out-of-range" as const,
);

const groundingDefectPlanArbitrary: fc.Arbitrary<GroundingDefectPlan> = fc.record({
  base: validScenarioArbitrary,
  defects: fc.array(groundingDefectKindArbitrary, { minLength: 1, maxLength: 3 }),
});

const permutationPlanArbitrary: fc.Arbitrary<PermutationPlan> = fc.record({
  scenarioKind: fc.constantFrom(
    "valid" as const,
    "schema-defect" as const,
    "grounding-defect" as const,
  ),
  valid: validScenarioArbitrary,
  schemaDefect: schemaDefectKindArbitrary,
  groundingDefect: groundingDefectKindArbitrary,
  permutation: fc.constantFrom("reverse" as const, "rotate" as const),
});

function rangesOf(spec: FileSpec): Array<{ start: number; end: number }> {
  const end = spec.rangeStart + spec.rangeSpan;
  if (spec.emptyRanges) return [];
  return spec.hasSecondRange
    ? [
        { start: spec.rangeStart, end },
        { start: end + 20, end: end + 20 + spec.rangeSpan },
      ]
    : [{ start: spec.rangeStart, end }];
}

// A spec with empty ranges stands for a deleted file: its diff adds no line.
function changedFile(path: string, spec: FileSpec): FactFile {
  return {
    path,
    status: spec.emptyRanges ? "deleted" : "modified",
    additions: spec.emptyRanges ? 0 : spec.rangeSpan + 1,
    deletions: 1,
    classification: "included",
    changedLineRanges: rangesOf(spec),
  };
}

const unchangedTestPath = (index: number): string => `tests/existing-${index}.test.ts`;

interface ScenarioFiles {
  /** Production files the PR changes, in plan order. */
  sources: Array<FactFile>;
  /** Test files the PR changes, deleted ones included. */
  tests: Array<FactFile>;
  noise: Array<FactFile>;
  /** Test files at head the PR does not touch. */
  unchangedTests: Array<string>;
}

function buildScenarioFiles(plan: ValidScenarioPlan): ScenarioFiles {
  const sources = plan.includedFiles.map((spec, i) =>
    changedFile(`src/module-${i}-${spec.id}.ts`, spec),
  );
  const tests = plan.changedTests.map((spec, i) =>
    changedFile(`tests/module-${i}-${spec.id}.test.ts`, spec),
  );
  const noise = plan.noiseFiles.map(
    (spec, i): FactFile => ({
      path: `generated/noise-${i}-${spec.id}.lock`,
      status: "modified",
      additions: 10,
      deletions: 2,
      classification: "noise",
      exclusion: { source: "built-in", pattern: "package-lock.json" },
      changedLineRanges: spec.emptyRanges
        ? []
        : [{ start: spec.rangeStart, end: spec.rangeStart + spec.rangeSpan }],
    }),
  );
  const unchangedTests = Array.from({ length: plan.unchangedTestCount }, (_, i) =>
    unchangedTestPath(i),
  );
  return { sources, tests, noise, unchangedTests };
}

/**
 * `facts.verificationFiles` as analyze promises it: the test files at head, so every changed test
 * that was not deleted and every untouched one.
 */
function buildFacts(scenario: ScenarioFiles): Facts {
  const files = [...scenario.sources, ...scenario.tests, ...scenario.noise];
  const includedFiles = files.filter((file) => file.classification === "included").length;
  return {
    schemaVersion: 3,
    change: {
      repo: "example/pr-storyboard",
      pullRequest: {
        number: 42,
        title: "Refine validation logic",
        body: "Ensure narrative references are grounded in facts.",
      },
      baseSha: "1111111",
      headSha: "2222222",
    },
    files,
    verificationFiles: [
      ...scenario.tests.filter((file) => file.status !== "deleted").map((file) => file.path),
      ...scenario.unchangedTests,
    ],
    risks: [],
    coverage: {
      unjudged: [],
      repository: { depth: "head-and-base", sourcesRead: 1, sourcesTotal: 1 },
    },
    stats: {
      totalFiles: files.length,
      includedFiles,
      excludedFiles: files.length - includedFiles,
      totalAdditions: files.reduce((sum, file) => sum + file.additions, 0),
      totalDeletions: files.reduce((sum, file) => sum + file.deletions, 0),
      truncated: false,
    },
  };
}

function buildValidEvidenceRef(file: FactFile, placement: LinePlacementKind): EvidenceRef {
  const firstRange = file.changedLineRanges[0];
  if (firstRange === undefined || placement === "file-only") {
    return { path: file.path };
  }
  const lastRange = file.changedLineRanges[file.changedLineRanges.length - 1] ?? firstRange;
  switch (placement) {
    case "single-start-line":
      return { path: file.path, startLine: firstRange.start };
    case "exact-range":
      return { path: file.path, startLine: firstRange.start, endLine: firstRange.end };
    case "touch-start":
      return {
        path: file.path,
        startLine: Math.max(1, firstRange.start - 2),
        endLine: firstRange.start,
      };
    case "touch-end":
      return {
        path: file.path,
        startLine: lastRange.end,
        endLine: lastRange.end + 3,
      };
    case "inner-subrange":
      return {
        path: file.path,
        startLine: firstRange.start,
        endLine: Math.min(firstRange.end, firstRange.start + 1),
      };
  }
}

/**
 * The verification comparison `index` cites. A mode the plan has no test for falls back to
 * `uncovered`: a deleted test is not at head, so it never counts as an available changed test.
 */
function resolveVerificationMode(plan: ValidScenarioPlan, index: number): VerificationMode {
  const mode = plan.verificationModes[index % plan.verificationModes.length] ?? "uncovered";
  const hasChanged = plan.changedTests.some((spec) => !spec.emptyRanges);
  const hasUnchanged = plan.unchangedTestCount > 0;
  const available =
    mode === "uncovered" ||
    (mode === "changed" && hasChanged) ||
    (mode === "unchanged" && hasUnchanged) ||
    (mode === "both" && hasChanged && hasUnchanged);
  return available ? mode : "uncovered";
}

// A changed test is cited with lines like any changed file (the first comparison uses the plan's
// placement); an untouched one by path alone, since it has no hunk.
function buildVerification(
  plan: ValidScenarioPlan,
  scenario: ScenarioFiles,
  index: number,
): OracleVerification {
  const mode = resolveVerificationMode(plan, index);
  if (mode === "uncovered") {
    return { status: "uncovered" };
  }
  const liveTests = scenario.tests.filter((file) => file.status !== "deleted");
  const evidence: Array<EvidenceRef> = [];
  const changedTest = liveTests[index % Math.max(1, liveTests.length)];
  if ((mode === "changed" || mode === "both") && changedTest !== undefined) {
    evidence.push(
      buildValidEvidenceRef(
        changedTest,
        index === 0 ? plan.summaryLinePlacement : "single-start-line",
      ),
    );
  }
  const unchangedTest =
    scenario.unchangedTests[index % Math.max(1, scenario.unchangedTests.length)];
  if ((mode === "unchanged" || mode === "both") && unchangedTest !== undefined) {
    evidence.push({ path: unchangedTest });
  }
  return { status: "covered", evidence };
}

function materializeValidScenario(plan: ValidScenarioPlan): {
  facts: Facts;
  narrative: OracleNarrative;
} {
  const scenario = buildScenarioFiles(plan);
  const facts = buildFacts(scenario);
  const included = facts.files.filter((file) => file.classification === "included");
  const noise = scenario.noise;
  const primaryTarget = included[0] ?? noise[0];
  if (primaryTarget === undefined) {
    throw new Error("valid scenario requires at least one file");
  }

  const primaryEvidence = buildValidEvidenceRef(primaryTarget, plan.summaryLinePlacement);
  const startingPointCap = Math.min(
    included.length,
    Math.min(5, Math.max(1, plan.startingPointCount)),
  );
  const startingPoints = included.slice(0, startingPointCap).map((file) => {
    const baseItem = {
      path: file.path,
      reason: `Core change in ${file.path}`,
    };
    return plan.includeStartingPointEvidence
      ? { ...baseItem, evidence: [buildValidEvidenceRef(file, "single-start-line")] }
      : baseItem;
  });

  const asIsToBeCount = Math.max(1, plan.asIsToBeCount);
  const asIsToBe: Array<OracleAsIsToBeItem> = Array.from({ length: asIsToBeCount }, (_, idx) => {
    const target =
      included.length > 0 ? (included[idx % included.length] ?? primaryTarget) : primaryTarget;
    return {
      topic: `Behavior shift ${idx + 1}`,
      ...(plan.includeAsIsToBeActor ? { actor: `Caller ${idx + 1}` } : {}),
      asIs: `Previous handling in ${target.path}`,
      toBe: `Updated handling in ${target.path}`,
      evidence: [
        buildValidEvidenceRef(target, idx === 0 ? plan.summaryLinePlacement : "single-start-line"),
      ],
      verification: buildVerification(plan, scenario, idx),
    };
  });

  const fileSummaries = included.map((file) => ({
    path: file.path,
    summary: `Updated ${file.path}`,
  }));
  if (plan.includeNoiseInFileSummaries && noise[0] !== undefined) {
    fileSummaries.push({
      path: noise[0].path,
      summary: `Regenerated ${noise[0].path}`,
    });
  }

  const unimplementedClaims: OracleNarrative["discrepancies"]["unimplementedClaims"] = [];
  if (plan.includeUnimplementedEmptyEvidence) {
    unimplementedClaims.push({
      description: "Mentioned migration script is not present in diff",
      evidence: [],
    });
  }
  if (plan.includeUnimplementedWithEvidence) {
    unimplementedClaims.push({
      description: "Mentioned config toggle only has a placeholder",
      evidence: [{ path: primaryTarget.path }],
    });
  }

  const narrative: OracleNarrative = {
    schemaVersion: 2,
    summary: {
      headline: "Validate narrative payloads against deterministic facts before rendering.",
      why: "Improve validation reliability before review",
      approach: "Validate narrative payloads against deterministic facts",
      what: "Enforce schema and evidence grounding rules",
      userImpact: {
        hasImpact: false,
        description: "No breaking behavior for end users",
      },
      evidence: [primaryEvidence],
    },
    asIsToBe,
    discrepancies: {
      unexplainedChanges: plan.includeUnexplained
        ? [
            {
              description: "Adjusted lockfile entries alongside code",
              evidence: [primaryEvidence],
            },
          ]
        : [],
      unimplementedClaims,
    },
    readingGuide: {
      startingPoints,
      fileSummaries,
    },
    risks: plan.includeRisk
      ? [
          {
            kind: "missing-test-for-behavior-change",
            severity: "medium",
            title: "Behavior change without direct test update",
            detail: "Verify edge cases for modified validation paths.",
            evidence: [primaryEvidence],
          },
        ]
      : [],
    ...(plan.includeBehaviorFlow
      ? {
          behaviorFlow: {
            kind: "flow" as const,
            title: "Narrative validation pipeline",
            nodes: [
              {
                id: "input",
                label: "Draft narrative",
                status: "unchanged" as const,
              },
              {
                id: "validate",
                label: "Schema & grounding check",
                detail: "Checks schema, evidence, and graph integrity",
                status: "changed" as const,
                evidence: [primaryEvidence],
              },
            ],
            edges: [
              {
                from: "input",
                to: "validate",
                label: "validateNarrative",
                status: "changed" as const,
              },
            ],
          },
        }
      : {}),
  };

  return { facts, narrative };
}

function materializeSchemaDefect(plan: SchemaDefectPlan): {
  facts: Facts;
  input: unknown;
  expectedPathPrefix: string;
} {
  const { facts, narrative } = materializeValidScenario(plan.base);
  const clone = structuredClone(narrative) as Record<string, unknown>;

  switch (plan.defect) {
    case "non-object-null":
      return { facts, input: null, expectedPathPrefix: "$" };
    case "non-object-array":
      return { facts, input: [], expectedPathPrefix: "$" };
    case "non-object-string":
      return { facts, input: "not-an-object", expectedPathPrefix: "$" };
    case "wrong-schema-version":
      return {
        facts,
        input: { ...clone, schemaVersion: 1 },
        expectedPathPrefix: "schemaVersion",
      };
    case "missing-summary": {
      const { summary: _removed, ...rest } = clone;
      return { facts, input: rest, expectedPathPrefix: "summary" };
    }
    case "missing-as-is-to-be": {
      const { asIsToBe: _removed, ...rest } = clone;
      return { facts, input: rest, expectedPathPrefix: "asIsToBe" };
    }
    case "empty-as-is-to-be":
      return {
        facts,
        input: { ...clone, asIsToBe: [] },
        expectedPathPrefix: "asIsToBe",
      };
    case "whitespace-as-is-to-be-topic": {
      const first = narrative.asIsToBe[0];
      return {
        facts,
        input: {
          ...clone,
          asIsToBe: [{ ...first, topic: "  \t  " }],
        },
        expectedPathPrefix: "asIsToBe[0].topic",
      };
    }
    case "whitespace-as-is-to-be-as-is": {
      const first = narrative.asIsToBe[0];
      return {
        facts,
        input: {
          ...clone,
          asIsToBe: [{ ...first, asIs: "  \n  " }],
        },
        expectedPathPrefix: "asIsToBe[0].asIs",
      };
    }
    case "whitespace-as-is-to-be-to-be": {
      const first = narrative.asIsToBe[0];
      return {
        facts,
        input: {
          ...clone,
          asIsToBe: [{ ...first, toBe: "   " }],
        },
        expectedPathPrefix: "asIsToBe[0].toBe",
      };
    }
    case "empty-as-is-to-be-evidence": {
      const first = narrative.asIsToBe[0];
      return {
        facts,
        input: {
          ...clone,
          asIsToBe: [{ ...first, evidence: [] }],
        },
        expectedPathPrefix: "asIsToBe[0].evidence",
      };
    }
    case "extra-as-is-to-be-field": {
      const first = narrative.asIsToBe[0];
      return {
        facts,
        input: {
          ...clone,
          asIsToBe: [{ ...first, unexpectedNestedField: true }],
        },
        expectedPathPrefix: "asIsToBe[0]",
      };
    }
    case "missing-verification": {
      const { verification: _removed, ...first } = narrative.asIsToBe[0] as OracleAsIsToBeItem;
      return {
        facts,
        input: { ...clone, asIsToBe: [first] },
        expectedPathPrefix: "asIsToBe[0].verification",
      };
    }
    case "covered-without-evidence": {
      const first = narrative.asIsToBe[0];
      return {
        facts,
        input: {
          ...clone,
          asIsToBe: [{ ...first, verification: { status: "covered", evidence: [] } }],
        },
        expectedPathPrefix: "asIsToBe[0].verification",
      };
    }
    case "unknown-verification-status": {
      const first = narrative.asIsToBe[0];
      return {
        facts,
        input: { ...clone, asIsToBe: [{ ...first, verification: { status: "weakened" } }] },
        expectedPathPrefix: "asIsToBe[0].verification",
      };
    }
    case "uncovered-with-evidence": {
      const first = narrative.asIsToBe[0];
      return {
        facts,
        input: {
          ...clone,
          asIsToBe: [
            {
              ...first,
              verification: {
                status: "uncovered",
                evidence: [{ path: narrative.summary.evidence[0]?.path ?? "a.ts" }],
              },
            },
          ],
        },
        expectedPathPrefix: "asIsToBe[0].verification",
      };
    }
    case "legacy-must-read-field": {
      const { startingPoints, ...restGuide } = narrative.readingGuide;
      return {
        facts,
        input: { ...clone, readingGuide: { ...restGuide, mustRead: startingPoints } },
        expectedPathPrefix: "readingGuide",
      };
    }
    case "legacy-undocumented-changes-field": {
      const { unexplainedChanges, ...restDiscrepancies } = narrative.discrepancies;
      return {
        facts,
        input: {
          ...clone,
          discrepancies: { ...restDiscrepancies, undocumentedChanges: unexplainedChanges },
        },
        expectedPathPrefix: "discrepancies",
      };
    }
    case "missing-discrepancies": {
      const { discrepancies: _removed, ...rest } = clone;
      return { facts, input: rest, expectedPathPrefix: "discrepancies" };
    }
    case "missing-reading-guide": {
      const { readingGuide: _removed, ...rest } = clone;
      return { facts, input: rest, expectedPathPrefix: "readingGuide" };
    }
    case "missing-risks": {
      const { risks: _removed, ...rest } = clone;
      return { facts, input: rest, expectedPathPrefix: "risks" };
    }
    case "whitespace-why":
      return {
        facts,
        input: {
          ...clone,
          summary: { ...narrative.summary, why: "   \t\n  " },
        },
        expectedPathPrefix: "summary.why",
      };
    case "missing-summary-headline": {
      const { headline: _removed, ...restSummary } = narrative.summary;
      return {
        facts,
        input: {
          ...clone,
          summary: restSummary,
        },
        expectedPathPrefix: "summary.headline",
      };
    }
    case "whitespace-summary-headline":
      return {
        facts,
        input: {
          ...clone,
          summary: { ...narrative.summary, headline: "  \n\t " },
        },
        expectedPathPrefix: "summary.headline",
      };
    case "whitespace-as-is-to-be-actor": {
      const first = narrative.asIsToBe[0];
      return {
        facts,
        input: {
          ...clone,
          asIsToBe: [{ ...first, actor: "   " }],
        },
        expectedPathPrefix: "asIsToBe[0].actor",
      };
    }
    case "legacy-flow-diagram-field":
      return {
        facts,
        input: {
          ...clone,
          flowDiagram: "flowchart LR\n  A --> B",
        },
        expectedPathPrefix: "$",
      };
    case "behavior-flow-too-few-nodes":
      return {
        facts,
        input: {
          ...clone,
          behaviorFlow: {
            kind: "flow",
            title: "Single node flow",
            nodes: [{ id: "only", label: "Only node", status: "added" }],
            edges: [{ from: "only", to: "only" }],
          },
        },
        expectedPathPrefix: "behaviorFlow.nodes",
      };
    case "behavior-flow-invalid-node-id":
      return {
        facts,
        input: {
          ...clone,
          behaviorFlow: {
            kind: "state",
            title: "Bad node id flow",
            nodes: [
              { id: "bad id!", label: "Invalid id", status: "added" },
              { id: "ok", label: "Valid id", status: "unchanged" },
            ],
            edges: [{ from: "bad id!", to: "ok" }],
          },
        },
        expectedPathPrefix: "behaviorFlow.nodes[0].id",
      };
    case "behavior-flow-empty-edges":
      return {
        facts,
        input: {
          ...clone,
          behaviorFlow: {
            kind: "sequence",
            title: "No edges flow",
            nodes: [
              { id: "a", label: "Node A", status: "unchanged" },
              { id: "b", label: "Node B", status: "added" },
            ],
            edges: [],
          },
        },
        expectedPathPrefix: "behaviorFlow.edges",
      };
    case "empty-summary-evidence":
      return {
        facts,
        input: {
          ...clone,
          summary: { ...narrative.summary, evidence: [] },
        },
        expectedPathPrefix: "summary.evidence",
      };
    case "empty-unexplained-evidence":
      return {
        facts,
        input: {
          ...clone,
          discrepancies: {
            ...narrative.discrepancies,
            unexplainedChanges: [{ description: "Extra change", evidence: [] }],
          },
        },
        expectedPathPrefix: "discrepancies.unexplainedChanges[0].evidence",
      };
    case "empty-risk-evidence":
      return {
        facts,
        input: {
          ...clone,
          risks: [
            {
              kind: "other",
              severity: "low",
              title: "Unsubstantiated risk",
              detail: "No evidence attached",
              evidence: [],
            },
          ],
        },
        expectedPathPrefix: "risks[0].evidence",
      };
    case "too-many-starting-points":
      return {
        facts,
        input: {
          ...clone,
          readingGuide: {
            ...narrative.readingGuide,
            startingPoints: Array.from({ length: 6 }, (_, idx) => ({
              path: `src/file-${idx}.ts`,
              reason: "Important file",
            })),
          },
        },
        expectedPathPrefix: "readingGuide.startingPoints",
      };
    case "extra-unknown-field":
      return {
        facts,
        input: { ...clone, unexpectedExtraField: true },
        expectedPathPrefix: "$",
      };
    case "zero-start-line":
      return {
        facts,
        input: {
          ...clone,
          summary: {
            ...narrative.summary,
            evidence: [{ path: narrative.summary.evidence[0]?.path ?? "a.ts", startLine: 0 }],
          },
        },
        expectedPathPrefix: "summary.evidence[0].startLine",
      };
    case "float-end-line":
      return {
        facts,
        input: {
          ...clone,
          summary: {
            ...narrative.summary,
            evidence: [
              {
                path: narrative.summary.evidence[0]?.path ?? "a.ts",
                startLine: 1,
                endLine: 2.5,
              },
            ],
          },
        },
        expectedPathPrefix: "summary.evidence[0].endLine",
      };
  }
}

interface ExpectedIssueKey {
  code: string;
  path: string;
}

/**
 * Pure reference model for grounding rules: derives the exact expected `{ code, path }`
 * list from `facts` and a schema-valid `narrative` without importing production validation code.
 */
function predictGroundingIssues(narrative: OracleNarrative, facts: Facts): Array<ExpectedIssueKey> {
  const filesByPath = new Map<string, FactFile>();
  for (const file of facts.files) {
    filesByPath.set(file.path, file);
  }
  const verificationFiles = new Set(facts.verificationFiles);

  const issues: Array<ExpectedIssueKey> = [];

  // Lines on a changed file must form a closed interval that meets one of its changed ranges.
  const checkLines = (ref: EvidenceRef, file: FactFile, itemPath: string) => {
    if (ref.startLine === undefined && ref.endLine === undefined) {
      return;
    }
    if (ref.startLine === undefined) {
      issues.push({ code: "EVIDENCE_LINE_OUT_OF_RANGE", path: itemPath });
      return;
    }
    const start = ref.startLine;
    const end = ref.endLine ?? start;
    const overlaps =
      start <= end &&
      file.changedLineRanges.some((range) => start <= range.end && end >= range.start);
    if (!overlaps) {
      issues.push({ code: "EVIDENCE_LINE_OUT_OF_RANGE", path: itemPath });
    }
  };

  const checkEvidenceList = (refs: ReadonlyArray<EvidenceRef>, prefix: string) => {
    for (let i = 0; i < refs.length; i += 1) {
      const ref = refs[i];
      if (!ref) continue;
      const itemPath = `${prefix}[${i}]`;
      const file = filesByPath.get(ref.path);
      if (file === undefined) {
        issues.push({ code: "EVIDENCE_PATH_NOT_FOUND", path: `${itemPath}.path` });
        continue;
      }
      checkLines(ref, file, itemPath);
    }
  };

  // ADR-0016: verification evidence names a test file at head. One the PR changed is cited like
  // any changed file; one it did not change has no hunk, so it carries no lines.
  const checkVerification = (refs: ReadonlyArray<EvidenceRef>, prefix: string) => {
    for (let i = 0; i < refs.length; i += 1) {
      const ref = refs[i];
      if (!ref) continue;
      const itemPath = `${prefix}[${i}]`;
      if (!verificationFiles.has(ref.path)) {
        issues.push({ code: "VERIFICATION_NOT_A_TEST_FILE", path: `${itemPath}.path` });
        continue;
      }
      const file = filesByPath.get(ref.path);
      if (file !== undefined) {
        checkLines(ref, file, itemPath);
      } else if (ref.startLine !== undefined || ref.endLine !== undefined) {
        issues.push({ code: "VERIFICATION_LINES_ON_UNCHANGED_FILE", path: itemPath });
      }
    }
  };

  checkEvidenceList(narrative.summary.evidence, "summary.evidence");

  for (let i = 0; i < narrative.asIsToBe.length; i += 1) {
    const item = narrative.asIsToBe[i];
    if (!item) continue;
    checkEvidenceList(item.evidence, `asIsToBe[${i}].evidence`);
    if (item.verification.status === "covered") {
      checkVerification(item.verification.evidence, `asIsToBe[${i}].verification.evidence`);
    }
  }

  for (let i = 0; i < narrative.discrepancies.unexplainedChanges.length; i += 1) {
    const item = narrative.discrepancies.unexplainedChanges[i];
    if (item) {
      checkEvidenceList(item.evidence, `discrepancies.unexplainedChanges[${i}].evidence`);
    }
  }

  for (let i = 0; i < narrative.discrepancies.unimplementedClaims.length; i += 1) {
    const item = narrative.discrepancies.unimplementedClaims[i];
    if (item) {
      checkEvidenceList(item.evidence, `discrepancies.unimplementedClaims[${i}].evidence`);
    }
  }

  const includedFiles = facts.files.filter((file) => file.classification === "included");
  if (includedFiles.length > 0 && narrative.readingGuide.startingPoints.length === 0) {
    issues.push({ code: "STARTING_POINT_REQUIRED", path: "readingGuide.startingPoints" });
  }

  const seenStartingPoints = new Set<string>();
  for (let i = 0; i < narrative.readingGuide.startingPoints.length; i += 1) {
    const item = narrative.readingGuide.startingPoints[i];
    if (!item) continue;
    const pathField = `readingGuide.startingPoints[${i}].path`;
    const file = filesByPath.get(item.path);
    if (file === undefined) {
      issues.push({ code: "STARTING_POINT_PATH_NOT_FOUND", path: pathField });
    } else if (file.classification === "noise") {
      issues.push({ code: "STARTING_POINT_NOISE_FILE", path: pathField });
    }
    if (seenStartingPoints.has(item.path)) {
      issues.push({ code: "STARTING_POINT_DUPLICATE_PATH", path: pathField });
    } else {
      seenStartingPoints.add(item.path);
    }
    if (item.evidence !== undefined) {
      checkEvidenceList(item.evidence, `readingGuide.startingPoints[${i}].evidence`);
    }
  }

  const seenSummaries = new Set<string>();
  for (let i = 0; i < narrative.readingGuide.fileSummaries.length; i += 1) {
    const item = narrative.readingGuide.fileSummaries[i];
    if (!item) continue;
    const pathField = `readingGuide.fileSummaries[${i}].path`;
    if (!filesByPath.has(item.path)) {
      issues.push({ code: "FILE_SUMMARY_PATH_NOT_FOUND", path: pathField });
    }
    if (seenSummaries.has(item.path)) {
      issues.push({ code: "FILE_SUMMARY_DUPLICATE_PATH", path: pathField });
    } else {
      seenSummaries.add(item.path);
    }
  }

  for (const included of includedFiles) {
    if (!seenSummaries.has(included.path)) {
      issues.push({ code: "FILE_SUMMARY_MISSING_INCLUDED", path: "readingGuide.fileSummaries" });
    }
  }

  for (let i = 0; i < narrative.risks.length; i += 1) {
    const risk = narrative.risks[i];
    if (risk) {
      checkEvidenceList(risk.evidence, `risks[${i}].evidence`);
    }
  }

  if (narrative.behaviorFlow !== undefined) {
    const seenNodeIds = new Set<string>();
    for (let i = 0; i < narrative.behaviorFlow.nodes.length; i += 1) {
      const node = narrative.behaviorFlow.nodes[i];
      if (!node) continue;
      if (seenNodeIds.has(node.id)) {
        issues.push({
          code: "BEHAVIOR_FLOW_DUPLICATE_NODE_ID",
          path: `behaviorFlow.nodes[${i}].id`,
        });
      } else {
        seenNodeIds.add(node.id);
      }
      if (node.evidence !== undefined) {
        checkEvidenceList(node.evidence, `behaviorFlow.nodes[${i}].evidence`);
      }
    }
    for (let i = 0; i < narrative.behaviorFlow.edges.length; i += 1) {
      const edge = narrative.behaviorFlow.edges[i];
      if (!edge) continue;
      if (!seenNodeIds.has(edge.from)) {
        issues.push({
          code: "BEHAVIOR_FLOW_UNKNOWN_EDGE_NODE",
          path: `behaviorFlow.edges[${i}].from`,
        });
      }
      if (!seenNodeIds.has(edge.to)) {
        issues.push({
          code: "BEHAVIOR_FLOW_UNKNOWN_EDGE_NODE",
          path: `behaviorFlow.edges[${i}].to`,
        });
      }
    }
  }

  return issues;
}

function sortIssueKeys(keys: ReadonlyArray<ExpectedIssueKey>): Array<ExpectedIssueKey> {
  return [...keys].sort((a, b) => {
    const pathA = typeof a.path === "string" ? a.path : "";
    const pathB = typeof b.path === "string" ? b.path : "";
    const codeA = typeof a.code === "string" ? a.code : "";
    const codeB = typeof b.code === "string" ? b.code : "";
    return pathA === pathB ? codeA.localeCompare(codeB) : pathA.localeCompare(pathB);
  });
}

function materializeGroundingDefectScenario(plan: GroundingDefectPlan): {
  facts: Facts;
  narrative: OracleNarrative;
} {
  // Ensure at least two ranged included files, one empty-range included file, one noise file, a
  // changed test, a deleted test, and two untouched tests so every grounding defect kind can
  // inject its exact failure mode deterministically.
  const baseIncluded: Array<FileSpec> = [
    { id: 101, rangeStart: 20, rangeSpan: 10, hasSecondRange: false, emptyRanges: false },
    { id: 102, rangeStart: 40, rangeSpan: 10, hasSecondRange: true, emptyRanges: false },
    { id: 103, rangeStart: 10, rangeSpan: 5, hasSecondRange: false, emptyRanges: true },
    ...plan.base.includedFiles.slice(0, 2),
  ];
  const baseNoise: Array<FileSpec> = [
    { id: 201, rangeStart: 1, rangeSpan: 5, hasSecondRange: false, emptyRanges: false },
    ...plan.base.noiseFiles.slice(0, 1),
  ];
  const baseTests: Array<FileSpec> = [
    { id: 301, rangeStart: 60, rangeSpan: 6, hasSecondRange: false, emptyRanges: false },
    { id: 302, rangeStart: 5, rangeSpan: 3, hasSecondRange: false, emptyRanges: true },
  ];

  const { facts, narrative } = materializeValidScenario({
    ...plan.base,
    includedFiles: baseIncluded,
    noiseFiles: baseNoise,
    changedTests: baseTests,
    unchangedTestCount: 2,
    verificationModes: ["both", "uncovered", "changed"],
    startingPointCount: 2,
    summaryLinePlacement: "exact-range",
    includeUnexplained: true,
    includeUnimplementedEmptyEvidence: false,
    includeUnimplementedWithEvidence: true,
    includeStartingPointEvidence: true,
    includeRisk: true,
    includeNoiseInFileSummaries: false,
    includeAsIsToBeActor: true,
    includeBehaviorFlow: true,
  });

  const rangedFile = facts.files[0];
  const secondIncluded = facts.files[1];
  const emptyRangesFile = facts.files[2];
  const noiseFile = facts.files.find((file) => file.classification === "noise");
  const liveTest = facts.files.find(
    (file) => file.path.startsWith("tests/") && file.status !== "deleted",
  );
  const deletedTest = facts.files.find(
    (file) => file.path.startsWith("tests/") && file.status === "deleted",
  );
  if (
    !rangedFile ||
    !secondIncluded ||
    !emptyRangesFile ||
    !noiseFile ||
    !liveTest ||
    !deletedTest
  ) {
    throw new Error("missing anchor files for grounding defect scenario");
  }
  const firstRange = rangedFile.changedLineRanges[0];
  const testRange = liveTest.changedLineRanges[0];
  if (!firstRange || !testRange) {
    throw new Error("missing range on anchor file");
  }

  const next = structuredClone(narrative);
  const uniqueDefects = [...new Set(plan.defects)];
  const coveredBy = (topic: string, evidence: Array<EvidenceRef>): OracleAsIsToBeItem => ({
    topic,
    asIs: "Previous behavior",
    toBe: "Updated behavior",
    evidence: [{ path: rangedFile.path }],
    verification: { status: "covered", evidence },
  });

  for (const defect of uniqueDefects) {
    switch (defect) {
      case "summary-unknown-path":
        next.summary.evidence.push({ path: "src/does-not-exist-summary.ts" });
        break;
      case "summary-line-before-range":
        next.summary.evidence.push({
          path: rangedFile.path,
          startLine: firstRange.start - 5,
          endLine: firstRange.start - 1,
        });
        break;
      case "summary-line-after-range":
        next.summary.evidence.push({
          path: rangedFile.path,
          startLine: firstRange.end + 1,
          endLine: firstRange.end + 4,
        });
        break;
      case "summary-line-inverted":
        next.summary.evidence.push({
          path: rangedFile.path,
          startLine: firstRange.start + 3,
          endLine: firstRange.start + 1,
        });
        break;
      case "summary-endline-without-startline":
        next.summary.evidence.push({
          path: rangedFile.path,
          endLine: firstRange.start,
        });
        break;
      case "summary-line-on-empty-ranges":
        next.summary.evidence.push({
          path: emptyRangesFile.path,
          startLine: 1,
        });
        break;
      case "as-is-to-be-unknown-path":
        next.asIsToBe.push({
          topic: "Hallucinated contrast file",
          asIs: "Previous behavior",
          toBe: "Updated behavior",
          evidence: [{ path: "src/does-not-exist-as-is-to-be.ts" }],
          verification: { status: "uncovered" },
        });
        break;
      case "as-is-to-be-line-out-of-range":
        next.asIsToBe.push({
          topic: "Out-of-range contrast line",
          asIs: "Previous behavior",
          toBe: "Updated behavior",
          evidence: [{ path: rangedFile.path, startLine: firstRange.end + 7 }],
          verification: { status: "uncovered" },
        });
        break;
      case "verification-unknown-path":
        next.asIsToBe.push(
          coveredBy("Hallucinated verification", [{ path: "tests/does-not-exist.test.ts" }]),
        );
        break;
      case "verification-production-file":
        next.asIsToBe.push(
          coveredBy("Production code as verification", [
            { path: rangedFile.path, startLine: firstRange.start },
          ]),
        );
        break;
      case "verification-deleted-test":
        next.asIsToBe.push(coveredBy("Deleted test as verification", [{ path: deletedTest.path }]));
        break;
      case "verification-start-line-on-unchanged-test":
        next.asIsToBe.push(
          coveredBy("Lines on an untouched test", [{ path: unchangedTestPath(0), startLine: 3 }]),
        );
        break;
      case "verification-end-line-on-unchanged-test":
        next.asIsToBe.push(
          coveredBy("End line on an untouched test", [{ path: unchangedTestPath(1), endLine: 4 }]),
        );
        break;
      case "verification-line-out-of-range":
        next.asIsToBe.push(
          coveredBy("Changed test cited outside its hunk", [
            { path: liveTest.path, startLine: testRange.end + 3 },
          ]),
        );
        break;
      case "unexplained-unknown-path":
        next.discrepancies.unexplainedChanges.push({
          description: "Hallucinated unexplained file",
          evidence: [{ path: "src/does-not-exist-unexplained.ts" }],
        });
        break;
      case "unexplained-line-out-of-range":
        next.discrepancies.unexplainedChanges.push({
          description: "Out-of-range unexplained line",
          evidence: [{ path: rangedFile.path, startLine: firstRange.end + 2 }],
        });
        break;
      case "unimplemented-unknown-path":
        next.discrepancies.unimplementedClaims.push({
          description: "Hallucinated unimplemented ref",
          evidence: [{ path: "src/does-not-exist-unimpl.ts" }],
        });
        break;
      case "unimplemented-line-out-of-range":
        next.discrepancies.unimplementedClaims.push({
          description: "Out-of-range unimplemented ref",
          evidence: [{ path: rangedFile.path, startLine: firstRange.start - 1 }],
        });
        break;
      case "starting-point-evidence-unknown-path":
        if (next.readingGuide.startingPoints[0]) {
          next.readingGuide.startingPoints[0].evidence = [
            { path: "src/does-not-exist-starting-point-ev.ts" },
          ];
        }
        break;
      case "starting-point-evidence-line-out-of-range":
        if (next.readingGuide.startingPoints[0]) {
          next.readingGuide.startingPoints[0].evidence = [
            { path: rangedFile.path, startLine: firstRange.end + 5 },
          ];
        }
        break;
      case "risk-unknown-path":
        next.risks.push({
          kind: "security",
          severity: "high",
          title: "Hallucinated risk file",
          detail: "Points to missing path",
          evidence: [{ path: "src/does-not-exist-risk.ts" }],
        });
        break;
      case "risk-line-out-of-range":
        next.risks.push({
          kind: "performance",
          severity: "medium",
          title: "Out-of-range risk line",
          detail: "Points outside diff lines",
          evidence: [{ path: rangedFile.path, startLine: firstRange.end + 10 }],
        });
        break;
      case "starting-point-required":
        next.readingGuide.startingPoints = [];
        break;
      case "starting-point-unknown-path":
        if (next.readingGuide.startingPoints.length < 5) {
          next.readingGuide.startingPoints.push({
            path: "src/does-not-exist-starting-point.ts",
            reason: "Non-existent file",
          });
        }
        break;
      case "starting-point-noise-file":
        if (next.readingGuide.startingPoints.length < 5) {
          next.readingGuide.startingPoints.push({
            path: noiseFile.path,
            reason: "Noise lockfile should not be a starting point",
          });
        }
        break;
      case "starting-point-duplicate-path":
        if (
          next.readingGuide.startingPoints.length > 0 &&
          next.readingGuide.startingPoints.length < 5
        ) {
          const firstItem = next.readingGuide.startingPoints[0];
          if (firstItem) {
            next.readingGuide.startingPoints.push({
              path: firstItem.path,
              reason: "Duplicate entry",
            });
          }
        }
        break;
      case "file-summary-unknown-path":
        next.readingGuide.fileSummaries.push({
          path: "src/does-not-exist-summary-entry.ts",
          summary: "Ghost file",
        });
        break;
      case "file-summary-duplicate-path": {
        const firstSummary = next.readingGuide.fileSummaries[0];
        if (firstSummary) {
          next.readingGuide.fileSummaries.push({
            path: firstSummary.path,
            summary: "Duplicate summary",
          });
        }
        break;
      }
      case "file-summary-missing-included":
        next.readingGuide.fileSummaries = next.readingGuide.fileSummaries.filter(
          (entry) => entry.path !== secondIncluded.path,
        );
        break;
      case "behavior-flow-duplicate-node-id":
        if (next.behaviorFlow !== undefined) {
          next.behaviorFlow.nodes.push({
            id: "input",
            label: "Duplicate input node",
            status: "added",
          });
        }
        break;
      case "behavior-flow-unknown-edge-from":
        if (next.behaviorFlow !== undefined) {
          next.behaviorFlow.edges.push({
            from: "missing_source",
            to: "validate",
          });
        }
        break;
      case "behavior-flow-unknown-edge-to":
        if (next.behaviorFlow !== undefined) {
          next.behaviorFlow.edges.push({
            from: "input",
            to: "missing_target",
          });
        }
        break;
      case "behavior-flow-node-evidence-unknown-path":
        if (next.behaviorFlow?.nodes[0]) {
          next.behaviorFlow.nodes[0].evidence = [{ path: "src/does-not-exist-flow-node.ts" }];
        }
        break;
      case "behavior-flow-node-evidence-line-out-of-range":
        if (next.behaviorFlow?.nodes[1]) {
          next.behaviorFlow.nodes[1].evidence = [
            { path: rangedFile.path, startLine: firstRange.end + 8 },
          ];
        }
        break;
    }
  }

  return { facts, narrative: next };
}

function permute<T>(items: ReadonlyArray<T>, mode: PermutationMode): Array<T> {
  if (items.length <= 1) {
    return [...items];
  }
  if (mode === "reverse") {
    return [...items].reverse();
  }
  const [head, ...tail] = items;
  return head === undefined ? [] : [...tail, head];
}

function getObservation(
  observations: ReadonlyArray<Observation>,
  checkpoint: string,
  lawName: string,
): { ok: true; value: unknown } | { ok: false; result: ReturnType<typeof violation> } {
  const thrown = observations.find((entry) => entry.checkpoint === "threw");
  if (thrown !== undefined) {
    return {
      ok: false,
      result: violation(
        "threw",
        `validateNarrative threw unexpectedly: ${String(thrown.value)}`,
        lawName,
        { actual: thrown.value, expected: null },
      ),
    };
  }
  const found = observations.find((entry) => entry.checkpoint === checkpoint);
  if (found === undefined) {
    return {
      ok: false,
      result: violation(checkpoint, `missing ${checkpoint} observation`, lawName, {
        actual: undefined,
        expected: "present",
      }),
    };
  }
  return { ok: true, value: found.value };
}

// Law 1: Total function — never throws on arbitrary unknown inputs.
oracleProperty({
  id: "validate-narrative-no-throw",
  owns: ["src/core/validate/validate-narrative.ts"],
  law: {
    statement:
      "For every unknown input value and every valid Facts object, validateNarrative(input, facts) returns a structured { ok: true, value } | { ok: false, issues } result without throwing.",
    authority: AUTHORITY_NO_THROW,
    limits:
      "Covers null, undefined, primitives, arrays, empty objects, and valid narratives against Facts with up to 11 changed files and 3 untouched test files.",
  },
  histories: {
    arbitrary: noThrowPlanArbitrary,
    runs: 100,
    fixedSeeds: [42],
    states: [
      "input-null",
      "input-undefined",
      "input-primitive",
      "input-array",
      "input-empty-object",
      "input-valid-narrative",
    ],
    constructed: [
      {
        name: "null input returns structured failure",
        enters: ["input-null"],
        build: (base): NoThrowPlan => ({ ...base, inputKind: "null" }),
      },
      {
        name: "undefined input returns structured failure",
        enters: ["input-undefined"],
        build: (base): NoThrowPlan => ({ ...base, inputKind: "undefined" }),
      },
      {
        name: "primitive input returns structured failure",
        enters: ["input-primitive"],
        build: (base): NoThrowPlan => ({ ...base, inputKind: "number" }),
      },
      {
        name: "array input returns structured failure",
        enters: ["input-array"],
        build: (base): NoThrowPlan => ({ ...base, inputKind: "array" }),
      },
      {
        name: "empty object returns structured failure",
        enters: ["input-empty-object"],
        build: (base): NoThrowPlan => ({ ...base, inputKind: "empty-object" }),
      },
      {
        name: "valid narrative returns structured success",
        enters: ["input-valid-narrative"],
        build: (base): NoThrowPlan => ({ ...base, inputKind: "valid-narrative" }),
      },
    ],
  },
  model: (plan) => ({
    expectedOk: plan.inputKind === "valid-narrative",
  }),
  reached: (plan) => {
    if (
      plan.inputKind === "number" ||
      plan.inputKind === "string" ||
      plan.inputKind === "boolean"
    ) {
      return ["input-primitive"];
    }
    return [`input-${plan.inputKind}`];
  },
  driver: (plan, observe) => {
    const { facts, narrative } = materializeValidScenario(plan.validScenario);
    const inputByKind: Record<UnknownInputKind, unknown> = {
      null: null,
      undefined: undefined,
      number: 123,
      string: "hello",
      boolean: true,
      array: [1, 2, 3],
      "empty-object": {},
      "valid-narrative": narrative,
    };
    try {
      const result = validateNarrative(inputByKind[plan.inputKind], facts);
      observe("shape", {
        ok: result.ok,
        hasValue: result.ok ? result.value !== undefined : false,
        issueCount: result.ok ? 0 : result.issues.length,
      });
    } catch (error) {
      observe("threw", error instanceof Error ? `${error.name}: ${error.message}` : String(error));
    }
  },
  check: (_plan, observations, expected) => {
    const obs = getObservation(observations, "shape", "validate-narrative-no-throw");
    if (!obs.ok) return obs.result;
    const actual = obs.value as { ok: boolean; hasValue: boolean; issueCount: number };
    if (actual.ok !== expected.expectedOk) {
      return violation("shape", "unexpected ok verdict", "validate-narrative-no-throw", {
        actual,
        expected,
      });
    }
    if (expected.expectedOk && !actual.hasValue) {
      return violation("shape", "ok: true missing value", "validate-narrative-no-throw", {
        actual,
        expected,
      });
    }
    if (!expected.expectedOk && actual.issueCount < 1) {
      return violation("shape", "ok: false missing issues", "validate-narrative-no-throw", {
        actual,
        expected,
      });
    }
    return pass;
  },
  calibrations: [
    {
      name: "rejects thrown error on null input",
      law: "validate-narrative-no-throw",
      history: { constructed: "null input returns structured failure" },
      driver: (_plan, observe) => {
        observe("threw", "TypeError: Cannot read properties of null");
      },
    },
  ],
});

// Law 2: Valid grounded narratives are accepted losslessly.
oracleProperty({
  id: "validate-narrative-accepts-valid",
  owns: ["src/core/validate/validate-narrative.ts"],
  law: {
    statement:
      "For every Narrative satisfying NarrativeSchema (schemaVersion 2, including summary.headline, at least one grounded asIsToBe comparison with optional actor and a verification that is uncovered or covered, and optional structured behaviorFlow with unique node IDs and valid edge endpoints) whose file and evidence references resolve to existing files and overlapping changedLineRanges (when lines are given), whose covered verification evidence names only files in facts.verificationFiles, with lines only on files the PR changed, whose startingPoints selects 1..5 unique included files (or 0 for noise-only PRs), and whose fileSummaries uniquely covers every included file, validateNarrative(input, facts) returns { ok: true, value } equal to the input.",
    authority: AUTHORITY_VALID,
    limits:
      "Up to 6 included files, 3 noise files, 2 changed and 3 untouched test files, with schemaVersion 2 and positive integer line numbers.",
  },
  histories: {
    arbitrary: validScenarioArbitrary,
    runs: 100,
    fixedSeeds: [42],
    states: [
      "noise-only-pr",
      "max-five-starting-points",
      "multiple-as-is-to-be",
      "with-as-is-to-be-actor",
      "line-file-only",
      "line-single-start",
      "line-exact-range",
      "line-touch-start",
      "line-touch-end",
      "unimplemented-empty-evidence",
      "noise-in-file-summaries",
      "with-behavior-flow",
      "verification-uncovered",
      "verification-changed-test",
      "verification-changed-test-with-lines",
      "verification-unchanged-test",
      "verification-both",
      "deleted-test-in-pr",
    ],
    constructed: [
      {
        name: "noise-only PR accepts empty startingPoints and empty fileSummaries",
        enters: ["noise-only-pr"],
        build: (base): ValidScenarioPlan => ({
          ...base,
          includedFiles: [],
          changedTests: [],
          noiseFiles: [
            { id: 1, rangeStart: 10, rangeSpan: 5, hasSecondRange: false, emptyRanges: false },
          ],
          includeNoiseInFileSummaries: false,
        }),
      },
      {
        name: "five starting points hit the upper cap",
        enters: ["max-five-starting-points"],
        build: (base): ValidScenarioPlan => ({
          ...base,
          includedFiles: Array.from({ length: 5 }, (_, i) => ({
            id: i + 1,
            rangeStart: 10 + i * 5,
            rangeSpan: 4,
            hasSecondRange: false,
            emptyRanges: false,
          })),
          startingPointCount: 5,
        }),
      },
      {
        name: "uncovered comparison accepted",
        enters: ["verification-uncovered"],
        build: (base): ValidScenarioPlan => ({ ...base, verificationModes: ["uncovered"] }),
      },
      {
        name: "comparison covered by a changed test cited by path",
        enters: ["verification-changed-test"],
        build: (base): ValidScenarioPlan => ({
          ...base,
          changedTests: [
            { id: 7, rangeStart: 30, rangeSpan: 4, hasSecondRange: false, emptyRanges: false },
          ],
          verificationModes: ["changed"],
          summaryLinePlacement: "file-only",
        }),
      },
      {
        name: "comparison covered by a changed test cited by its changed lines",
        enters: ["verification-changed-test", "verification-changed-test-with-lines"],
        build: (base): ValidScenarioPlan => ({
          ...base,
          changedTests: [
            { id: 7, rangeStart: 30, rangeSpan: 4, hasSecondRange: true, emptyRanges: false },
          ],
          verificationModes: ["changed"],
          summaryLinePlacement: "touch-end",
        }),
      },
      {
        name: "comparison covered by a test the PR does not touch",
        enters: ["verification-unchanged-test"],
        build: (base): ValidScenarioPlan => ({
          ...base,
          unchangedTestCount: 2,
          verificationModes: ["unchanged"],
        }),
      },
      {
        name: "comparison covered by a changed and an untouched test",
        enters: ["verification-both"],
        build: (base): ValidScenarioPlan => ({
          ...base,
          changedTests: [
            { id: 8, rangeStart: 12, rangeSpan: 3, hasSecondRange: false, emptyRanges: false },
          ],
          unchangedTestCount: 1,
          verificationModes: ["both"],
        }),
      },
      {
        name: "deleted test in the PR falls back to an uncovered comparison",
        enters: ["deleted-test-in-pr"],
        build: (base): ValidScenarioPlan => ({
          ...base,
          changedTests: [
            { id: 9, rangeStart: 5, rangeSpan: 2, hasSecondRange: false, emptyRanges: true },
          ],
          verificationModes: ["changed"],
        }),
      },
      {
        name: "multiple asIsToBe comparisons accepted",
        enters: ["multiple-as-is-to-be"],
        build: (base): ValidScenarioPlan => ({
          ...base,
          asIsToBeCount: 3,
        }),
      },
      {
        name: "file-only evidence without line numbers",
        enters: ["line-file-only"],
        build: (base): ValidScenarioPlan => ({
          ...base,
          includedFiles: [
            { id: 1, rangeStart: 10, rangeSpan: 5, hasSecondRange: false, emptyRanges: false },
          ],
          summaryLinePlacement: "file-only",
        }),
      },
      {
        name: "single startLine without endLine",
        enters: ["line-single-start"],
        build: (base): ValidScenarioPlan => ({
          ...base,
          includedFiles: [
            { id: 1, rangeStart: 10, rangeSpan: 5, hasSecondRange: false, emptyRanges: false },
          ],
          summaryLinePlacement: "single-start-line",
        }),
      },
      {
        name: "exact changed line range",
        enters: ["line-exact-range"],
        build: (base): ValidScenarioPlan => ({
          ...base,
          includedFiles: [
            { id: 1, rangeStart: 10, rangeSpan: 5, hasSecondRange: false, emptyRanges: false },
          ],
          summaryLinePlacement: "exact-range",
        }),
      },
      {
        name: "evidence range touches exact start boundary",
        enters: ["line-touch-start"],
        build: (base): ValidScenarioPlan => ({
          ...base,
          includedFiles: [
            { id: 1, rangeStart: 10, rangeSpan: 5, hasSecondRange: false, emptyRanges: false },
          ],
          summaryLinePlacement: "touch-start",
        }),
      },
      {
        name: "evidence range touches exact end boundary",
        enters: ["line-touch-end"],
        build: (base): ValidScenarioPlan => ({
          ...base,
          includedFiles: [
            { id: 1, rangeStart: 10, rangeSpan: 5, hasSecondRange: true, emptyRanges: false },
          ],
          summaryLinePlacement: "touch-end",
        }),
      },
      {
        name: "unimplemented claim allowed with empty evidence",
        enters: ["unimplemented-empty-evidence"],
        build: (base): ValidScenarioPlan => ({
          ...base,
          includeUnimplementedEmptyEvidence: true,
        }),
      },
      {
        name: "optional noise file summary accepted alongside included summaries",
        enters: ["noise-in-file-summaries"],
        build: (base): ValidScenarioPlan => ({
          ...base,
          includeNoiseInFileSummaries: true,
        }),
      },
      {
        name: "optional asIsToBe actor preserved",
        enters: ["with-as-is-to-be-actor"],
        build: (base): ValidScenarioPlan => ({
          ...base,
          includeAsIsToBeActor: true,
        }),
      },
      {
        name: "optional structured behaviorFlow preserved",
        enters: ["with-behavior-flow"],
        build: (base): ValidScenarioPlan => ({
          ...base,
          includeBehaviorFlow: true,
        }),
      },
    ],
  },
  model: (plan) => ({
    expected: { ok: true as const, value: materializeValidScenario(plan).narrative },
  }),
  reached: (plan) => {
    const states: Array<string> = [];
    const includedCount = plan.includedFiles.length + plan.changedTests.length;
    if (includedCount === 0) states.push("noise-only-pr");
    if (Math.min(includedCount, Math.min(5, plan.startingPointCount)) === 5) {
      states.push("max-five-starting-points");
    }
    if (plan.asIsToBeCount >= 2) {
      states.push("multiple-as-is-to-be");
    }
    if (plan.includeAsIsToBeActor) {
      states.push("with-as-is-to-be-actor");
    }
    const modes = Array.from({ length: Math.max(1, plan.asIsToBeCount) }, (_, idx) =>
      resolveVerificationMode(plan, idx),
    );
    if (modes.includes("uncovered")) states.push("verification-uncovered");
    if (modes.some((mode) => mode === "changed" || mode === "both")) {
      states.push("verification-changed-test");
    }
    if (
      (modes[0] === "changed" || modes[0] === "both") &&
      plan.summaryLinePlacement !== "file-only"
    ) {
      states.push("verification-changed-test-with-lines");
    }
    if (modes.includes("unchanged")) states.push("verification-unchanged-test");
    if (modes.includes("both")) states.push("verification-both");
    if (plan.changedTests.some((spec) => spec.emptyRanges)) states.push("deleted-test-in-pr");
    const primary = plan.includedFiles[0] ?? plan.changedTests[0] ?? plan.noiseFiles[0];
    if (plan.summaryLinePlacement === "file-only") {
      states.push("line-file-only");
    } else if (primary && !primary.emptyRanges) {
      if (plan.summaryLinePlacement === "single-start-line") states.push("line-single-start");
      if (plan.summaryLinePlacement === "exact-range") states.push("line-exact-range");
      if (plan.summaryLinePlacement === "touch-start") states.push("line-touch-start");
      if (plan.summaryLinePlacement === "touch-end") states.push("line-touch-end");
    }
    if (plan.includeUnimplementedEmptyEvidence) states.push("unimplemented-empty-evidence");
    if (plan.includeNoiseInFileSummaries && plan.noiseFiles.length > 0) {
      states.push("noise-in-file-summaries");
    }
    if (plan.includeBehaviorFlow) states.push("with-behavior-flow");
    return states;
  },
  driver: (plan, observe) => {
    const { facts, narrative } = materializeValidScenario(plan);
    try {
      observe("result", validateNarrative(narrative, facts));
    } catch (error) {
      observe("threw", error instanceof Error ? `${error.name}: ${error.message}` : String(error));
    }
  },
  check: (_plan, observations, expected) => {
    const obs = getObservation(observations, "result", "validate-narrative-accepts-valid");
    if (!obs.ok) return obs.result;
    return (
      differs(
        "result",
        "validate-narrative-accepts-valid",
        obs.value,
        expected.expected,
        "valid narrative was rejected or altered",
      ) ?? pass
    );
  },
  calibrations: [
    {
      name: "rejects false failure on valid narrative",
      law: "validate-narrative-accepts-valid",
      history: { constructed: "exact changed line range" },
      driver: (_plan, observe) => {
        observe("result", {
          ok: false,
          issues: [{ code: "SCHEMA_INVALID", path: "summary", message: "bogus error" }],
        });
      },
    },
  ],
});

// Law 3: Schema violations and missing required sections are rejected with actionable SCHEMA_INVALID issues.
oracleProperty({
  id: "validate-narrative-rejects-schema-violations",
  owns: ["src/core/validate/validate-narrative.ts"],
  law: {
    statement:
      "For every input violating NarrativeSchema (non-object, a schemaVersion other than 2, missing required section including summary.headline, asIsToBe, or an asIsToBe verification, empty asIsToBe, whitespace-only required or optional non-empty text, empty required evidence array including a covered verification's, an unknown verification status or evidence on an uncovered one, invalid behaviorFlow shape or bounds, startingPoints exceeding 5, unknown extra keys including legacy flowDiagram, mustRead, and undocumentedChanges, or non-positive/non-integer line numbers), validateNarrative(input, facts) returns { ok: false, issues } with actionable SCHEMA_INVALID issues identifying the failing field path.",
    authority: AUTHORITY_SCHEMA,
    limits:
      "Covers representative schema violations across all top-level and nested required fields.",
  },
  histories: {
    arbitrary: schemaDefectPlanArbitrary,
    runs: 100,
    fixedSeeds: [42],
    states: [
      "defect-non-object-null",
      "defect-non-object-array",
      "defect-non-object-string",
      "defect-wrong-schema-version",
      "defect-missing-summary",
      "defect-missing-as-is-to-be",
      "defect-empty-as-is-to-be",
      "defect-whitespace-as-is-to-be-topic",
      "defect-whitespace-as-is-to-be-as-is",
      "defect-whitespace-as-is-to-be-to-be",
      "defect-empty-as-is-to-be-evidence",
      "defect-extra-as-is-to-be-field",
      "defect-missing-verification",
      "defect-covered-without-evidence",
      "defect-unknown-verification-status",
      "defect-uncovered-with-evidence",
      "defect-missing-discrepancies",
      "defect-missing-reading-guide",
      "defect-missing-risks",
      "defect-whitespace-why",
      "defect-missing-summary-headline",
      "defect-whitespace-summary-headline",
      "defect-whitespace-as-is-to-be-actor",
      "defect-legacy-flow-diagram-field",
      "defect-legacy-must-read-field",
      "defect-legacy-undocumented-changes-field",
      "defect-behavior-flow-too-few-nodes",
      "defect-behavior-flow-invalid-node-id",
      "defect-behavior-flow-empty-edges",
      "defect-empty-summary-evidence",
      "defect-empty-unexplained-evidence",
      "defect-empty-risk-evidence",
      "defect-too-many-starting-points",
      "defect-extra-unknown-field",
      "defect-zero-start-line",
      "defect-float-end-line",
    ],
    constructed: (
      [
        "non-object-null",
        "non-object-array",
        "non-object-string",
        "wrong-schema-version",
        "missing-summary",
        "missing-as-is-to-be",
        "empty-as-is-to-be",
        "whitespace-as-is-to-be-topic",
        "whitespace-as-is-to-be-as-is",
        "whitespace-as-is-to-be-to-be",
        "empty-as-is-to-be-evidence",
        "extra-as-is-to-be-field",
        "missing-verification",
        "covered-without-evidence",
        "unknown-verification-status",
        "uncovered-with-evidence",
        "missing-discrepancies",
        "missing-reading-guide",
        "missing-risks",
        "whitespace-why",
        "missing-summary-headline",
        "whitespace-summary-headline",
        "whitespace-as-is-to-be-actor",
        "legacy-flow-diagram-field",
        "legacy-must-read-field",
        "legacy-undocumented-changes-field",
        "behavior-flow-too-few-nodes",
        "behavior-flow-invalid-node-id",
        "behavior-flow-empty-edges",
        "empty-summary-evidence",
        "empty-unexplained-evidence",
        "empty-risk-evidence",
        "too-many-starting-points",
        "extra-unknown-field",
        "zero-start-line",
        "float-end-line",
      ] as const
    ).map((defect) => ({
      name: `schema rejects ${defect}`,
      enters: [`defect-${defect}`],
      build: (base: SchemaDefectPlan): SchemaDefectPlan => ({ ...base, defect }),
    })),
  },
  model: (plan) => ({
    expectedPathPrefix: materializeSchemaDefect(plan).expectedPathPrefix,
  }),
  reached: (plan) => [`defect-${plan.defect}`],
  driver: (plan, observe) => {
    const { facts, input } = materializeSchemaDefect(plan);
    try {
      observe("result", validateNarrative(input, facts));
    } catch (error) {
      observe("threw", error instanceof Error ? `${error.name}: ${error.message}` : String(error));
    }
  },
  check: (_plan, observations, expected) => {
    const obs = getObservation(
      observations,
      "result",
      "validate-narrative-rejects-schema-violations",
    );
    if (!obs.ok) return obs.result;
    const result = obs.value as {
      ok?: unknown;
      value?: unknown;
      issues?: Array<{ code?: unknown; path?: unknown; message?: unknown }>;
    };

    if (result.ok !== false) {
      return violation(
        "result",
        "schema-invalid input did not return ok: false",
        "validate-narrative-rejects-schema-violations",
        { actual: result, expected: { ok: false } },
      );
    }
    if (!Array.isArray(result.issues) || result.issues.length === 0) {
      return violation(
        "result",
        "schema rejection returned no issues",
        "validate-narrative-rejects-schema-violations",
        { actual: result, expected: "at least one SCHEMA_INVALID issue" },
      );
    }
    for (const issue of result.issues) {
      if (issue.code !== "SCHEMA_INVALID") {
        return violation(
          "result",
          `expected SCHEMA_INVALID, got ${String(issue.code)}`,
          "validate-narrative-rejects-schema-violations",
          { actual: issue, expected: { code: "SCHEMA_INVALID" } },
        );
      }
      if (
        typeof issue.path !== "string" ||
        issue.path.trim().length === 0 ||
        typeof issue.message !== "string" ||
        issue.message.trim().length === 0
      ) {
        return violation(
          "result",
          "issue path and message must be non-empty strings",
          "validate-narrative-rejects-schema-violations",
          { actual: issue, expected: "non-empty string path and message" },
        );
      }
    }
    const matchesPath = result.issues.some(
      (issue) =>
        typeof issue.path === "string" && issue.path.startsWith(expected.expectedPathPrefix),
    );
    if (!matchesPath) {
      return violation(
        "result",
        `no issue path started with ${expected.expectedPathPrefix}`,
        "validate-narrative-rejects-schema-violations",
        { actual: result.issues, expected: expected.expectedPathPrefix },
      );
    }
    return pass;
  },
  calibrations: [
    {
      name: "rejects silent acceptance of missing summary",
      law: "validate-narrative-rejects-schema-violations",
      history: { constructed: "schema rejects missing-summary" },
      driver: (_plan, observe) => {
        observe("result", { ok: true, value: {} });
      },
    },
  ],
});

// Law 4: All ungrounded evidence paths, invalid/non-overlapping line ranges, and reading-guide violations are reported.
oracleProperty({
  id: "validate-narrative-grounds-references",
  owns: ["src/core/validate/validate-narrative.ts"],
  law: {
    statement:
      "For every schema-valid Narrative with ungrounded evidence paths across any of the seven evidence sites (summary, asIsToBe, unexplainedChanges, unimplementedClaims, startingPoints, risks, behaviorFlow.nodes), invalid or non-overlapping line ranges, covered verification evidence naming a path outside facts.verificationFiles (VERIFICATION_NOT_A_TEST_FILE), carrying lines on a file the PR did not change (VERIFICATION_LINES_ON_UNCHANGED_FILE), or carrying invalid or non-overlapping lines on a changed file, invalid or missing startingPoints entries, unknown/duplicate/missing fileSummaries entries, or duplicate behaviorFlow node IDs / unknown edge endpoints, validateNarrative(input, facts) returns { ok: false, issues } reporting every grounding or graph-integrity violation with its exact code and field path.",
    authority: AUTHORITY_GROUNDING,
    limits:
      "Schema-valid narratives mutated with one to three grounding or graph-integrity defects across all evidence sites, verification evidence, reading-guide rules, and behaviorFlow structure.",
  },
  histories: {
    arbitrary: groundingDefectPlanArbitrary,
    runs: 100,
    fixedSeeds: [42],
    states: [
      "ground-summary-unknown-path",
      "ground-summary-line-before-range",
      "ground-summary-line-after-range",
      "ground-summary-line-inverted",
      "ground-summary-endline-without-startline",
      "ground-summary-line-on-empty-ranges",
      "ground-as-is-to-be-unknown-path",
      "ground-as-is-to-be-line-out-of-range",
      "ground-verification-unknown-path",
      "ground-verification-production-file",
      "ground-verification-deleted-test",
      "ground-verification-start-line-on-unchanged-test",
      "ground-verification-end-line-on-unchanged-test",
      "ground-verification-line-out-of-range",
      "ground-unexplained-unknown-path",
      "ground-unexplained-line-out-of-range",
      "ground-unimplemented-unknown-path",
      "ground-unimplemented-line-out-of-range",
      "ground-starting-point-evidence-unknown-path",
      "ground-starting-point-evidence-line-out-of-range",
      "ground-risk-unknown-path",
      "ground-risk-line-out-of-range",
      "ground-starting-point-required",
      "ground-starting-point-unknown-path",
      "ground-starting-point-noise-file",
      "ground-starting-point-duplicate-path",
      "ground-file-summary-unknown-path",
      "ground-file-summary-duplicate-path",
      "ground-file-summary-missing-included",
      "ground-behavior-flow-duplicate-node-id",
      "ground-behavior-flow-unknown-edge-from",
      "ground-behavior-flow-unknown-edge-to",
      "ground-behavior-flow-node-evidence-unknown-path",
      "ground-behavior-flow-node-evidence-line-out-of-range",
    ],
    constructed: (
      [
        "summary-unknown-path",
        "summary-line-before-range",
        "summary-line-after-range",
        "summary-line-inverted",
        "summary-endline-without-startline",
        "summary-line-on-empty-ranges",
        "as-is-to-be-unknown-path",
        "as-is-to-be-line-out-of-range",
        "verification-unknown-path",
        "verification-production-file",
        "verification-deleted-test",
        "verification-start-line-on-unchanged-test",
        "verification-end-line-on-unchanged-test",
        "verification-line-out-of-range",
        "unexplained-unknown-path",
        "unexplained-line-out-of-range",
        "unimplemented-unknown-path",
        "unimplemented-line-out-of-range",
        "starting-point-evidence-unknown-path",
        "starting-point-evidence-line-out-of-range",
        "risk-unknown-path",
        "risk-line-out-of-range",
        "starting-point-required",
        "starting-point-unknown-path",
        "starting-point-noise-file",
        "starting-point-duplicate-path",
        "file-summary-unknown-path",
        "file-summary-duplicate-path",
        "file-summary-missing-included",
        "behavior-flow-duplicate-node-id",
        "behavior-flow-unknown-edge-from",
        "behavior-flow-unknown-edge-to",
        "behavior-flow-node-evidence-unknown-path",
        "behavior-flow-node-evidence-line-out-of-range",
      ] as const
    ).map((defect) => ({
      name: `grounding catches ${defect}`,
      enters: [`ground-${defect}`],
      build: (base: GroundingDefectPlan): GroundingDefectPlan => ({
        base: base.base,
        defects: [defect],
      }),
    })),
  },
  model: (plan) => {
    const { facts, narrative } = materializeGroundingDefectScenario(plan);
    return {
      expectedIssues: sortIssueKeys(predictGroundingIssues(narrative, facts)),
    };
  },
  reached: (plan) => [...new Set(plan.defects)].map((defect) => `ground-${defect}`),
  driver: (plan, observe) => {
    const { facts, narrative } = materializeGroundingDefectScenario(plan);
    try {
      observe("result", validateNarrative(narrative, facts));
    } catch (error) {
      observe("threw", error instanceof Error ? `${error.name}: ${error.message}` : String(error));
    }
  },
  check: (_plan, observations, expected) => {
    const obs = getObservation(observations, "result", "validate-narrative-grounds-references");
    if (!obs.ok) return obs.result;
    const result = obs.value as {
      ok?: unknown;
      value?: unknown;
      issues?: Array<{ code?: unknown; path?: unknown; message?: unknown }>;
    };

    if (result.ok !== false) {
      return violation(
        "result",
        "ungrounded narrative did not return ok: false",
        "validate-narrative-grounds-references",
        { actual: result, expected: { ok: false, issues: expected.expectedIssues } },
      );
    }
    if (!Array.isArray(result.issues)) {
      return violation(
        "result",
        "grounding rejection missing issues array",
        "validate-narrative-grounds-references",
        { actual: result, expected: expected.expectedIssues },
      );
    }
    for (const issue of result.issues) {
      if (
        typeof issue.code !== "string" ||
        typeof issue.path !== "string" ||
        issue.path.trim().length === 0 ||
        typeof issue.message !== "string" ||
        issue.message.trim().length === 0
      ) {
        return violation(
          "result",
          "grounding issue code, path, and message must be non-empty strings",
          "validate-narrative-grounds-references",
          { actual: issue, expected: "non-empty string code, path, and message" },
        );
      }
    }
    const actualKeys = sortIssueKeys(
      result.issues.map((issue) => ({ code: String(issue.code), path: String(issue.path) })),
    );
    return (
      differs(
        "result",
        "validate-narrative-grounds-references",
        actualKeys,
        expected.expectedIssues,
        "grounding issues differed from independent model",
      ) ?? pass
    );
  },
  calibrations: [
    {
      name: "rejects dropped grounding issue",
      law: "validate-narrative-grounds-references",
      history: { constructed: "grounding catches summary-unknown-path" },
      driver: (_plan, observe) => {
        observe("result", { ok: true, value: {} });
      },
    },
    {
      name: "rejects dropped asIsToBe grounding issue",
      law: "validate-narrative-grounds-references",
      history: { constructed: "grounding catches as-is-to-be-unknown-path" },
      driver: (_plan, observe) => {
        observe("result", { ok: true, value: {} });
      },
    },
    {
      name: "rejects dropped behaviorFlow unknown edge node issue",
      law: "validate-narrative-grounds-references",
      history: { constructed: "grounding catches behavior-flow-unknown-edge-to" },
      driver: (_plan, observe) => {
        observe("result", { ok: true, value: {} });
      },
    },
    {
      name: "rejects wrong issue code on noise starting point",
      law: "validate-narrative-grounds-references",
      history: { constructed: "grounding catches starting-point-noise-file" },
      driver: (_plan, observe) => {
        observe("result", {
          ok: false,
          issues: [
            {
              code: "STARTING_POINT_PATH_NOT_FOUND",
              path: "readingGuide.startingPoints[2].path",
              message: "wrong code",
            },
          ],
        });
      },
    },
    {
      name: "rejects a production file accepted as verification",
      law: "validate-narrative-grounds-references",
      history: { constructed: "grounding catches verification-production-file" },
      driver: (_plan, observe) => {
        observe("result", { ok: true, value: {} });
      },
    },
    {
      name: "rejects lines on an untouched test reported as out of range",
      law: "validate-narrative-grounds-references",
      history: { constructed: "grounding catches verification-start-line-on-unchanged-test" },
      driver: (plan, observe) => {
        const { narrative } = materializeGroundingDefectScenario(plan);
        observe("result", {
          ok: false,
          issues: [
            {
              code: "EVIDENCE_LINE_OUT_OF_RANGE",
              path: `asIsToBe[${narrative.asIsToBe.length - 1}].verification.evidence[0]`,
              message: "wrong code",
            },
          ],
        });
      },
    },
  ],
});

// Law 5: Determinism across repeated calls and invariance to facts.files permutation.
oracleProperty({
  id: "validate-narrative-deterministic-and-order-independent",
  owns: ["src/core/validate/validate-narrative.ts"],
  law: {
    statement:
      "For every input and Facts, validateNarrative(input, facts) produces identical results on repeated calls, and its ok verdict and issue { code, path } multiset are invariant under any permutation of facts.files and of facts.verificationFiles.",
    authority: AUTHORITY_DETERMINISM,
    limits:
      "Checks reverse and rotate permutations of facts.files and facts.verificationFiles together over valid, schema-invalid, and ungrounded narratives.",
  },
  histories: {
    arbitrary: permutationPlanArbitrary,
    runs: 100,
    fixedSeeds: [42],
    states: [
      "perm-valid-reverse",
      "perm-valid-rotate",
      "perm-schema-reverse",
      "perm-grounding-reverse",
      "perm-grounding-rotate",
    ],
    constructed: [
      {
        name: "valid narrative invariant under reversed facts.files",
        enters: ["perm-valid-reverse"],
        build: (base): PermutationPlan => ({
          ...base,
          scenarioKind: "valid",
          permutation: "reverse",
        }),
      },
      {
        name: "valid narrative invariant under rotated facts.files",
        enters: ["perm-valid-rotate"],
        build: (base): PermutationPlan => ({
          ...base,
          scenarioKind: "valid",
          permutation: "rotate",
        }),
      },
      {
        name: "schema defect invariant under reversed facts.files",
        enters: ["perm-schema-reverse"],
        build: (base): PermutationPlan => ({
          ...base,
          scenarioKind: "schema-defect",
          permutation: "reverse",
        }),
      },
      {
        name: "grounding defect invariant under reversed facts.files",
        enters: ["perm-grounding-reverse"],
        build: (base): PermutationPlan => ({
          ...base,
          scenarioKind: "grounding-defect",
          permutation: "reverse",
        }),
      },
      {
        name: "grounding defect invariant under rotated facts.files",
        enters: ["perm-grounding-rotate"],
        build: (base): PermutationPlan => ({
          ...base,
          scenarioKind: "grounding-defect",
          permutation: "rotate",
        }),
      },
    ],
  },
  model: () => ({ deterministic: true, permutationInvariant: true }),
  reached: (plan) => {
    if (plan.scenarioKind === "valid") return [`perm-valid-${plan.permutation}`];
    if (plan.scenarioKind === "schema-defect") {
      return plan.permutation === "reverse" ? ["perm-schema-reverse"] : [];
    }
    return [`perm-grounding-${plan.permutation}`];
  },
  driver: (plan, observe) => {
    let facts: Facts;
    let input: unknown;
    if (plan.scenarioKind === "valid") {
      const materialized = materializeValidScenario(plan.valid);
      facts = materialized.facts;
      input = materialized.narrative;
    } else if (plan.scenarioKind === "schema-defect") {
      const materialized = materializeSchemaDefect({ base: plan.valid, defect: plan.schemaDefect });
      facts = materialized.facts;
      input = materialized.input;
    } else {
      const materialized = materializeGroundingDefectScenario({
        base: plan.valid,
        defects: [plan.groundingDefect],
      });
      facts = materialized.facts;
      input = materialized.narrative;
    }

    const permutedFacts: Facts = {
      ...facts,
      files: permute(facts.files, plan.permutation),
      verificationFiles: permute(facts.verificationFiles, plan.permutation),
    };

    try {
      const first = validateNarrative(input, facts);
      const second = validateNarrative(input, facts);
      const permuted = validateNarrative(input, permutedFacts);
      observe("comparison", {
        first,
        second,
        firstOk: first.ok,
        permutedOk: permuted.ok,
        firstIssueKeys: first.ok
          ? []
          : sortIssueKeys(first.issues.map((i) => ({ code: i.code, path: i.path }))),
        permutedIssueKeys: permuted.ok
          ? []
          : sortIssueKeys(permuted.issues.map((i) => ({ code: i.code, path: i.path }))),
      });
    } catch (error) {
      observe("threw", error instanceof Error ? `${error.name}: ${error.message}` : String(error));
    }
  },
  check: (_plan, observations) => {
    const obs = getObservation(
      observations,
      "comparison",
      "validate-narrative-deterministic-and-order-independent",
    );
    if (!obs.ok) return obs.result;
    const data = obs.value as {
      first: unknown;
      second: unknown;
      firstOk: boolean;
      permutedOk: boolean;
      firstIssueKeys: Array<ExpectedIssueKey>;
      permutedIssueKeys: Array<ExpectedIssueKey>;
    };

    const repeatDiff = differs(
      "comparison",
      "validate-narrative-deterministic-and-order-independent",
      data.second,
      data.first,
      "repeated calls produced different results",
    );
    if (repeatDiff !== undefined) return repeatDiff;

    if (data.permutedOk !== data.firstOk) {
      return violation(
        "comparison",
        "permuting facts.files changed ok verdict",
        "validate-narrative-deterministic-and-order-independent",
        { actual: data.permutedOk, expected: data.firstOk },
      );
    }

    return (
      differs(
        "comparison",
        "validate-narrative-deterministic-and-order-independent",
        data.permutedIssueKeys,
        data.firstIssueKeys,
        "permuting facts.files changed validation issue set",
      ) ?? pass
    );
  },
  calibrations: [
    {
      name: "rejects order-dependent verdict flip",
      law: "validate-narrative-deterministic-and-order-independent",
      history: { constructed: "valid narrative invariant under reversed facts.files" },
      driver: (_plan, observe) => {
        observe("comparison", {
          first: { ok: true, value: {} },
          second: { ok: true, value: {} },
          firstOk: true,
          permutedOk: false,
          firstIssueKeys: [],
          permutedIssueKeys: [
            { code: "STARTING_POINT_REQUIRED", path: "readingGuide.startingPoints" },
          ],
        });
      },
    },
  ],
});
