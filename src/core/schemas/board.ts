import { z } from "zod";
import { NonEmptyStringSchema, SCHEMA_VERSION } from "./common.js";
import { FactsSchema } from "./facts.js";
import { NarrativeSchema } from "./narrative.js";

export const GenerationModeSchema = z.enum(["auto", "manual", "facts-only"]);

export const GenerationInfoSchema = z
  .object({
    mode: GenerationModeSchema,
    generator: NonEmptyStringSchema,
    model: NonEmptyStringSchema.optional(),
  })
  .strict();

export const BoardSchema = z
  .object({
    schemaVersion: z.literal(SCHEMA_VERSION),
    generatedAt: z.iso.datetime({ offset: true }),
    generation: GenerationInfoSchema,
    degraded: z.boolean(),
    degradedReason: NonEmptyStringSchema.optional(),
    facts: FactsSchema,
    narrative: NarrativeSchema.nullable(),
  })
  .strict();

export type GenerationMode = z.infer<typeof GenerationModeSchema>;
export type GenerationInfo = z.infer<typeof GenerationInfoSchema>;
export type Board = z.infer<typeof BoardSchema>;
