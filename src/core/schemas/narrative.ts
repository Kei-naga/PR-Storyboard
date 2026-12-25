import { z } from "zod";
import { EvidenceRefSchema, NonEmptyStringSchema, RiskSeveritySchema } from "./common.js";

/** Moves only when the shape an AI has to write changes, not with every change to saved data. */
export const NARRATIVE_SCHEMA_VERSION = 2 as const;

export const MAX_STARTING_POINTS = 5 as const;
export const MAX_BEHAVIOR_FLOW_NODES = 12 as const;
export const MAX_BEHAVIOR_FLOW_EDGES = 24 as const;

export const UserImpactSchema = z
  .object({
    hasImpact: z.boolean(),
    description: NonEmptyStringSchema,
  })
  .strict();

export const NarrativeSummarySchema = z
  .object({
    headline: NonEmptyStringSchema,
    why: NonEmptyStringSchema,
    approach: NonEmptyStringSchema,
    what: NonEmptyStringSchema,
    userImpact: UserImpactSchema,
    evidence: z.array(EvidenceRefSchema).min(1),
  })
  .strict();

/**
 * The AI's claim about what protects a behavior change: the tests it names, or none. "Weakened" is
 * not a claim the AI makes; the board derives it from facts.
 */
export const VerificationSchema = z.discriminatedUnion("status", [
  z
    .object({
      status: z.literal("covered"),
      evidence: z.array(EvidenceRefSchema).min(1),
    })
    .strict(),
  z.object({ status: z.literal("uncovered") }).strict(),
]);

export const AsIsToBeItemSchema = z
  .object({
    topic: NonEmptyStringSchema,
    actor: NonEmptyStringSchema.optional(),
    asIs: NonEmptyStringSchema,
    toBe: NonEmptyStringSchema,
    evidence: z.array(EvidenceRefSchema).min(1),
    verification: VerificationSchema,
  })
  .strict();

export const UnexplainedChangeSchema = z
  .object({
    description: NonEmptyStringSchema,
    evidence: z.array(EvidenceRefSchema).min(1),
  })
  .strict();

export const UnimplementedClaimSchema = z
  .object({
    description: NonEmptyStringSchema,
    evidence: z.array(EvidenceRefSchema),
  })
  .strict();

export const DiscrepanciesSchema = z
  .object({
    unexplainedChanges: z.array(UnexplainedChangeSchema),
    unimplementedClaims: z.array(UnimplementedClaimSchema),
  })
  .strict();

export const StartingPointSchema = z
  .object({
    path: NonEmptyStringSchema,
    reason: NonEmptyStringSchema,
    evidence: z.array(EvidenceRefSchema).optional(),
  })
  .strict();

export const FileSummarySchema = z
  .object({
    path: NonEmptyStringSchema,
    summary: NonEmptyStringSchema,
  })
  .strict();

export const ReadingGuideSchema = z
  .object({
    startingPoints: z.array(StartingPointSchema).max(MAX_STARTING_POINTS),
    fileSummaries: z.array(FileSummarySchema),
  })
  .strict();

export const AiRiskKindSchema = z.enum([
  "missing-test-for-behavior-change",
  "over-engineering",
  "breaking-change",
  "security",
  "performance",
  "other",
]);

export const NarrativeRiskSchema = z
  .object({
    kind: AiRiskKindSchema,
    severity: RiskSeveritySchema,
    title: NonEmptyStringSchema,
    detail: NonEmptyStringSchema,
    evidence: z.array(EvidenceRefSchema).min(1),
  })
  .strict();

export const BehaviorFlowKindSchema = z.enum(["flow", "state", "sequence"]);

export const BehaviorFlowChangeStatusSchema = z.enum(["unchanged", "added", "changed", "removed"]);

export const BehaviorFlowNodeIdSchema = z.string().regex(/^[a-zA-Z0-9_-]{1,40}$/);

export const BehaviorFlowNodeSchema = z
  .object({
    id: BehaviorFlowNodeIdSchema,
    label: NonEmptyStringSchema,
    detail: NonEmptyStringSchema.optional(),
    status: BehaviorFlowChangeStatusSchema,
    evidence: z.array(EvidenceRefSchema).optional(),
  })
  .strict();

export const BehaviorFlowEdgeSchema = z
  .object({
    from: BehaviorFlowNodeIdSchema,
    to: BehaviorFlowNodeIdSchema,
    label: NonEmptyStringSchema.optional(),
    status: BehaviorFlowChangeStatusSchema.optional(),
  })
  .strict();

export const BehaviorFlowSchema = z
  .object({
    kind: BehaviorFlowKindSchema,
    title: NonEmptyStringSchema,
    nodes: z.array(BehaviorFlowNodeSchema).min(2).max(MAX_BEHAVIOR_FLOW_NODES),
    edges: z.array(BehaviorFlowEdgeSchema).min(1).max(MAX_BEHAVIOR_FLOW_EDGES),
  })
  .strict();

export const NarrativeSchema = z
  .object({
    schemaVersion: z.literal(NARRATIVE_SCHEMA_VERSION),
    summary: NarrativeSummarySchema,
    asIsToBe: z.array(AsIsToBeItemSchema).min(1),
    discrepancies: DiscrepanciesSchema,
    readingGuide: ReadingGuideSchema,
    risks: z.array(NarrativeRiskSchema),
    behaviorFlow: BehaviorFlowSchema.optional(),
  })
  .strict();

export type UserImpact = z.infer<typeof UserImpactSchema>;
export type NarrativeSummary = z.infer<typeof NarrativeSummarySchema>;
export type Verification = z.infer<typeof VerificationSchema>;
export type AsIsToBeItem = z.infer<typeof AsIsToBeItemSchema>;
export type UnexplainedChange = z.infer<typeof UnexplainedChangeSchema>;
export type UnimplementedClaim = z.infer<typeof UnimplementedClaimSchema>;
export type Discrepancies = z.infer<typeof DiscrepanciesSchema>;
export type StartingPoint = z.infer<typeof StartingPointSchema>;
export type FileSummary = z.infer<typeof FileSummarySchema>;
export type ReadingGuide = z.infer<typeof ReadingGuideSchema>;
export type AiRiskKind = z.infer<typeof AiRiskKindSchema>;
export type NarrativeRisk = z.infer<typeof NarrativeRiskSchema>;
export type BehaviorFlowKind = z.infer<typeof BehaviorFlowKindSchema>;
export type BehaviorFlowChangeStatus = z.infer<typeof BehaviorFlowChangeStatusSchema>;
export type BehaviorFlowNode = z.infer<typeof BehaviorFlowNodeSchema>;
export type BehaviorFlowEdge = z.infer<typeof BehaviorFlowEdgeSchema>;
export type BehaviorFlow = z.infer<typeof BehaviorFlowSchema>;
export type Narrative = z.infer<typeof NarrativeSchema>;
