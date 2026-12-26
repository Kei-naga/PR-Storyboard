import { z } from "zod";
import {
  EvidenceRefSchema,
  LineRangeSchema,
  NonEmptyStringSchema,
  RiskSeveritySchema,
  SchemaVersionSchema,
} from "./common.js";
import { PrFileStatusSchema, PullRequestMetaSchema } from "./pr.js";

export const FileClassificationSchema = z.enum(["included", "noise"]);

/** The names of a file's exports that the PR removed, changed, or added, each group sorted. */
export const ExportChangesSchema = z
  .object({
    removed: z.array(NonEmptyStringSchema),
    changed: z.array(NonEmptyStringSchema),
    added: z.array(NonEmptyStringSchema),
  })
  .strict();

/** The rule that left a file out of the analysis. */
export const ExclusionSchema = z
  .object({
    source: z.enum(["built-in", "gitattributes", "config"]),
    /** The glob that matched, as its source writes it; a generated-code marker has none. */
    pattern: NonEmptyStringSchema.optional(),
  })
  .strict();

export const FactFileSchema = z
  .object({
    path: NonEmptyStringSchema,
    status: PrFileStatusSchema,
    previousPath: NonEmptyStringSchema.optional(),
    additions: z.number().int().min(0),
    deletions: z.number().int().min(0),
    classification: FileClassificationSchema,
    exclusion: ExclusionSchema.optional(),
    changedLineRanges: z.array(LineRangeSchema),
    exportChanges: ExportChangesSchema.optional(),
  })
  .strict()
  .refine((file) => (file.classification === "noise") === (file.exclusion !== undefined), {
    message: "a noise file, and no other, must have an exclusion",
    path: ["exclusion"],
  });

export const DeterministicRiskKindSchema = z.enum([
  "dependency-new",
  "dependency-major",
  "db-migration",
  "config-env",
  "ci-deploy",
  "auth-permission",
  "public-api",
  "test-deletion",
  "test-insufficient",
  "secret-suspect",
  "over-engineering",
  "test-disabled",
  "assertion-removed",
  "expectation-changed",
  "snapshot-bulk-update",
  "check-suppressed",
  "schema-definition",
  "module-dependency-new",
]);

/** The specification or constraint area a signal is about (ADR-0002); code-level signals have none. */
export const ConstraintAreaSchema = z.enum([
  "public-api",
  "data-structure",
  "config",
  "permission",
  "dependency",
  "ci-deploy",
  "architecture",
]);

const NamesSchema = z.array(NonEmptyStringSchema);
const CountSchema = z.number().int().min(0);

const signalOf = <K extends z.infer<typeof DeterministicRiskKindSchema>, V extends z.ZodRawShape>(
  kind: K,
  values: V,
) =>
  z
    .object({
      kind: z.literal(kind),
      severity: RiskSeveritySchema,
      ...values,
      evidence: z.array(EvidenceRefSchema),
      constraint: ConstraintAreaSchema.optional(),
      hardToReverse: z.boolean(),
    })
    .strict();

const ON_PATH = { path: NonEmptyStringSchema };
const PACKAGES = { ...ON_PATH, packages: NamesSchema.min(1) };
const LINE_COUNTS = { ...ON_PATH, added: CountSchema, removed: CountSchema };

/**
 * One signal of the analysis. It carries the values its kind is about and no sentence; whoever
 * shows it words it in the reader's language (ADR-0043).
 */
export const FactRiskSignalSchema = z.discriminatedUnion("kind", [
  signalOf("dependency-new", PACKAGES),
  signalOf("dependency-major", PACKAGES),
  signalOf("db-migration", ON_PATH),
  signalOf("config-env", { ...ON_PATH, subject: z.enum(["environment", "behavvy-settings"]) }),
  signalOf("ci-deploy", {}),
  signalOf("auth-permission", ON_PATH),
  signalOf("public-api", {
    ...ON_PATH,
    previousPath: NonEmptyStringSchema.optional(),
    ...ExportChangesSchema.shape,
  }),
  signalOf("test-deletion", { ...ON_PATH, deletedImplementations: NamesSchema }),
  signalOf("test-insufficient", { changedLines: CountSchema }),
  signalOf("secret-suspect", {
    ...ON_PATH,
    secret: z.enum(["aws-access-key", "github-token", "private-key-header", "hardcoded-literal"]),
  }),
  signalOf("over-engineering", {
    ...ON_PATH,
    name: NonEmptyStringSchema,
    abstraction: z.enum(["interface", "abstract-class", "trait"]),
    implementation: z.object({ ...ON_PATH, name: NonEmptyStringSchema }).strict(),
  }),
  signalOf("test-disabled", LINE_COUNTS),
  signalOf("assertion-removed", LINE_COUNTS),
  signalOf("expectation-changed", LINE_COUNTS),
  signalOf("snapshot-bulk-update", { removedLines: CountSchema }),
  signalOf("check-suppressed", LINE_COUNTS),
  signalOf("schema-definition", ON_PATH),
  signalOf("module-dependency-new", { from: NonEmptyStringSchema, to: NonEmptyStringSchema }),
]);

export const DependencyModuleSchema = z
  .object({
    id: NonEmptyStringSchema,
    changed: z.boolean(),
  })
  .strict();

export const DependencyEdgeSchema = z
  .object({
    from: NonEmptyStringSchema,
    to: NonEmptyStringSchema,
  })
  .strict();

export const DependencyGraphSchema = z
  .object({
    modules: z.array(DependencyModuleSchema),
    edges: z.array(DependencyEdgeSchema),
  })
  .strict();

/** What the analysis judges per language (ADR-0026). */
export const JudgedItemSchema = z.enum(["syntax", "disabling", "assertions", "dependency"]);

/** Changed files that an item applies to, in a language where the analysis cannot judge it. */
export const UnjudgedSchema = z
  .object({
    item: JudgedItemSchema,
    language: NonEmptyStringSchema,
    files: z.array(NonEmptyStringSchema).min(1),
  })
  .strict();

/** How far beyond the patch the analysis read, and how many of the tracked source files. */
export const RepositoryCoverageSchema = z.union([
  z.object({ depth: z.literal("patch-only") }).strict(),
  z
    .object({
      depth: z.enum(["head-only", "head-and-base"]),
      sourcesRead: z.number().int().min(0),
      sourcesTotal: z.number().int().min(0),
    })
    .strict()
    .refine(({ sourcesRead, sourcesTotal }) => sourcesRead <= sourcesTotal, {
      message: "sourcesRead must not exceed sourcesTotal",
    }),
]);

export const CoverageSchema = z
  .object({ unjudged: z.array(UnjudgedSchema), repository: RepositoryCoverageSchema })
  .strict();

export const FactsStatsSchema = z
  .object({
    totalFiles: z.number().int().min(0),
    includedFiles: z.number().int().min(0),
    excludedFiles: z.number().int().min(0),
    totalAdditions: z.number().int().min(0),
    totalDeletions: z.number().int().min(0),
    truncated: z.boolean(),
  })
  .strict();

export const FactsChangeSchema = z
  .object({
    repo: NonEmptyStringSchema,
    baseSha: NonEmptyStringSchema,
    headSha: NonEmptyStringSchema,
    pullRequest: PullRequestMetaSchema.optional(),
  })
  .strict();

export const FactsSchema = z
  .object({
    schemaVersion: SchemaVersionSchema,
    change: FactsChangeSchema,
    files: z
      .array(FactFileSchema)
      .refine((files) => new Set(files.map((file) => file.path)).size === files.length, {
        message: "facts.files entries must have unique paths",
      }),
    /** Test files present at head, changed by the PR or not: what a verification may cite. */
    verificationFiles: z.array(NonEmptyStringSchema),
    risks: z.array(FactRiskSignalSchema),
    /** Where the absence of a risk says nothing. */
    coverage: CoverageSchema,
    dependencyGraph: DependencyGraphSchema.optional(),
    stats: FactsStatsSchema,
  })
  .strict();

export type FileClassification = z.infer<typeof FileClassificationSchema>;
export type ExportChanges = z.infer<typeof ExportChangesSchema>;
export type Exclusion = z.infer<typeof ExclusionSchema>;
export type FactFile = z.infer<typeof FactFileSchema>;
export type DeterministicRiskKind = z.infer<typeof DeterministicRiskKindSchema>;
export type ConstraintArea = z.infer<typeof ConstraintAreaSchema>;
export type FactRiskSignal = z.infer<typeof FactRiskSignalSchema>;
export type JudgedItem = z.infer<typeof JudgedItemSchema>;
export type Unjudged = z.infer<typeof UnjudgedSchema>;
export type RepositoryCoverage = z.infer<typeof RepositoryCoverageSchema>;
export type Coverage = z.infer<typeof CoverageSchema>;
export type DependencyGraph = z.infer<typeof DependencyGraphSchema>;
export type FactsStats = z.infer<typeof FactsStatsSchema>;
export type FactsChange = z.infer<typeof FactsChangeSchema>;
export type Facts = z.infer<typeof FactsSchema>;
