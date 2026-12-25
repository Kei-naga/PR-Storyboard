import { z } from "zod";

/** The version of collected data, facts, and boards. A narrative has a version of its own. */
export const SCHEMA_VERSION = 3 as const;

export const SchemaVersionSchema = z.literal(SCHEMA_VERSION, {
  error: `Unsupported schemaVersion: expected ${SCHEMA_VERSION}. Data saved by another version of Behavvy is not converted; collect and analyze the change again.`,
});

export const NonEmptyStringSchema = z
  .string()
  .regex(/\S/, "Must contain at least one non-whitespace character");

export const LineRangeSchema = z
  .object({
    start: z.number().int().min(1),
    end: z.number().int().min(1),
  })
  .strict()
  .refine((range) => range.start <= range.end, {
    message: "LineRange start must be less than or equal to end",
    path: ["end"],
  });

export const EvidenceRefSchema = z
  .object({
    path: NonEmptyStringSchema,
    startLine: z.number().int().min(1).optional(),
    endLine: z.number().int().min(1).optional(),
  })
  .strict();

export const RiskSeveritySchema = z.enum(["low", "medium", "high"]);

export type LineRange = z.infer<typeof LineRangeSchema>;
export type EvidenceRef = z.infer<typeof EvidenceRefSchema>;
export type RiskSeverity = z.infer<typeof RiskSeveritySchema>;
