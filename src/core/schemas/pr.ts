import { z } from "zod";
import { NonEmptyStringSchema, SCHEMA_VERSION } from "./common.js";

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

export const PrDataSchema = z
  .object({
    schemaVersion: z.literal(SCHEMA_VERSION),
    repo: NonEmptyStringSchema,
    number: z.number().int().min(1),
    title: NonEmptyStringSchema,
    body: z.string(),
    url: z.string().optional(),
    author: z.string().optional(),
    baseSha: NonEmptyStringSchema,
    headSha: NonEmptyStringSchema,
    commits: z.array(PrCommitSchema),
    files: z.array(PrFileSchema),
    /** Every file path at `headSha`, when the SCM could list them; possibly truncated. */
    headFiles: z.array(NonEmptyStringSchema).optional(),
  })
  .strict();

export type PrFileStatus = z.infer<typeof PrFileStatusSchema>;
export type PrCommit = z.infer<typeof PrCommitSchema>;
export type PrFile = z.infer<typeof PrFileSchema>;
export type PrData = z.infer<typeof PrDataSchema>;
