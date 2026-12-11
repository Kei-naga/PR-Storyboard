import type { Clock } from "../ports/index.js";
import {
  type Board,
  BoardSchema,
  type Facts,
  type GenerationInfo,
  type Narrative,
  SCHEMA_VERSION,
} from "../schemas/index.js";

export interface BuildBoardOptions {
  facts: Facts;
  narrative: Narrative | null;
  clock: Clock;
  generation: GenerationInfo;
  degradedReason?: string;
}

const DEFAULT_DEGRADED_REASON =
  "Facts-only board rendered because change size exceeded limits or no AI narrative was provided.";

export function buildBoard(options: BuildBoardOptions): Board {
  const generatedAt = options.clock.now().toISOString();
  const degraded = options.facts.stats.truncated || options.narrative === null;

  if (degraded) {
    return BoardSchema.parse({
      schemaVersion: SCHEMA_VERSION,
      generatedAt,
      generation: {
        mode: "facts-only",
        generator: options.generation.generator,
      },
      degraded: true,
      degradedReason: options.degradedReason ?? DEFAULT_DEGRADED_REASON,
      facts: options.facts,
      narrative: null,
    });
  }

  return BoardSchema.parse({
    schemaVersion: SCHEMA_VERSION,
    generatedAt,
    generation: options.generation,
    degraded: false,
    facts: options.facts,
    narrative: options.narrative,
  });
}
