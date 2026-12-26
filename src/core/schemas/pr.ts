import { z } from "zod";
import { NonEmptyStringSchema, SchemaVersionSchema } from "./common.js";

export const PrFileStatusSchema = z.enum(["added", "modified", "deleted", "renamed"]);

export const PrCommitSchema = z
  .object({
    sha: NonEmptyStringSchema,
    message: z.string(),
    author: z.string().optional(),
    committedAt: z.string().optional(),
  })
  .strict();

export const PrFileSchema = z
  .object({
    path: NonEmptyStringSchema,
    status: PrFileStatusSchema,
    previousPath: NonEmptyStringSchema.optional(),
    additions: z.number().int().min(0),
    deletions: z.number().int().min(0),
    patch: z.string().optional(),
    binary: z.boolean().optional(),
  })
  .strict();

export const PullRequestMetaSchema = z
  .object({
    number: z.number().int().min(1),
    title: NonEmptyStringSchema,
    body: z.string(),
    url: z.string().optional(),
    author: z.string().optional(),
  })
  .strict();

/** The files at `baseSha` that steer the analysis, as text; a file the repository lacks is absent. */
export const BaseSettingsSchema = z
  .object({
    config: z.string().optional(),
    gitattributes: z.string().optional(),
  })
  .strict();

/** A change between two commits: what a board is about, whether or not a pull request holds it. */
export const PrDataSchema = z
  .object({
    schemaVersion: SchemaVersionSchema,
    repo: NonEmptyStringSchema,
    /** The commit the change starts from, which the tip of the base branch can be ahead of. */
    baseSha: NonEmptyStringSchema,
    headSha: NonEmptyStringSchema,
    /** Absent when the change is not a pull request. */
    pullRequest: PullRequestMetaSchema.optional(),
    commits: z.array(PrCommitSchema),
    files: z.array(PrFileSchema),
    /** Every file path at `headSha`; absent when they were not listed. */
    headFiles: z.array(NonEmptyStringSchema).optional(),
    baseSettings: BaseSettingsSchema.optional(),
  })
  .strict();

export type PrFileStatus = z.infer<typeof PrFileStatusSchema>;
export type PrCommit = z.infer<typeof PrCommitSchema>;
export type PrFile = z.infer<typeof PrFileSchema>;
export type PullRequestMeta = z.infer<typeof PullRequestMetaSchema>;
export type BaseSettings = z.infer<typeof BaseSettingsSchema>;
export type PrData = z.infer<typeof PrDataSchema>;
/** A change read from a pull request. */
export type PullRequestData = PrData & { pullRequest: PullRequestMeta };
