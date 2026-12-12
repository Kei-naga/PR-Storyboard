import { z } from "zod";
import {
  EvidenceRefSchema,
  NonEmptyStringSchema,
  RiskSeveritySchema,
  SCHEMA_VERSION,
} from "./common.js";

export const MAX_MUST_READ_FILES = 5 as const;

export const UserImpactSchema = z
  .object({
    hasImpact: z.boolean(),
    description: NonEmptyStringSchema,
  })
  .strict();

export const NarrativeSummarySchema = z
  .object({
    why: NonEmptyStringSchema,
    approach: NonEmptyStringSchema,
    what: NonEmptyStringSchema,
    userImpact: UserImpactSchema,
    evidence: z.array(EvidenceRefSchema).min(1),
  })
  .strict();

export const AsIsToBeItemSchema = z
  .object({
    topic: NonEmptyStringSchema,
    asIs: NonEmptyStringSchema,
    toBe: NonEmptyStringSchema,
    evidence: z.array(EvidenceRefSchema).min(1),
  })
  .strict();

export const UndocumentedChangeSchema = z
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
    undocumentedChanges: z.array(UndocumentedChangeSchema),
    unimplementedClaims: z.array(UnimplementedClaimSchema),
  })
  .strict();

export const MustReadItemSchema = z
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
    mustRead: z.array(MustReadItemSchema).max(MAX_MUST_READ_FILES),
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

export const NarrativeSchema = z
  .object({
    schemaVersion: z.literal(SCHEMA_VERSION),
    summary: NarrativeSummarySchema,
    asIsToBe: z.array(AsIsToBeItemSchema).min(1),
    discrepancies: DiscrepanciesSchema,
    readingGuide: ReadingGuideSchema,
    risks: z.array(NarrativeRiskSchema),
    flowDiagram: NonEmptyStringSchema.optional(),
  })
  .strict();

export type UserImpact = z.infer<typeof UserImpactSchema>;
export type NarrativeSummary = z.infer<typeof NarrativeSummarySchema>;
export type AsIsToBeItem = z.infer<typeof AsIsToBeItemSchema>;
export type UndocumentedChange = z.infer<typeof UndocumentedChangeSchema>;
export type UnimplementedClaim = z.infer<typeof UnimplementedClaimSchema>;
export type Discrepancies = z.infer<typeof DiscrepanciesSchema>;
export type MustReadItem = z.infer<typeof MustReadItemSchema>;
export type FileSummary = z.infer<typeof FileSummarySchema>;
export type ReadingGuide = z.infer<typeof ReadingGuideSchema>;
export type AiRiskKind = z.infer<typeof AiRiskKindSchema>;
export type NarrativeRisk = z.infer<typeof NarrativeRiskSchema>;
export type Narrative = z.infer<typeof NarrativeSchema>;
