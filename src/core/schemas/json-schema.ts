import { z } from "zod";
import { BoardSchema } from "./board.js";
import { FactsSchema } from "./facts.js";
import { NarrativeSchema } from "./narrative.js";
import { PrDataSchema } from "./pr.js";

export type JsonSchemaDocument = Record<string, unknown>;

export function getPrDataJsonSchema(): JsonSchemaDocument {
  return z.toJSONSchema(PrDataSchema);
}

export function getFactsJsonSchema(): JsonSchemaDocument {
  return z.toJSONSchema(FactsSchema);
}

export function getNarrativeJsonSchema(): JsonSchemaDocument {
  return z.toJSONSchema(NarrativeSchema);
}

export function getBoardJsonSchema(): JsonSchemaDocument {
  return z.toJSONSchema(BoardSchema);
}
