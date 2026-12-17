import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { FactsSchema, validateNarrative } from "../../src/core/index.js";

const FIXTURES_DIR = path.resolve("tests/fixtures/narratives");

function loadJson(fileName: string): unknown {
  return JSON.parse(readFileSync(path.join(FIXTURES_DIR, fileName), "utf8")) as unknown;
}

const sampleFacts = FactsSchema.parse(loadJson("sample-facts.json"));

describe("validateNarrative contract against recorded narrative fixtures", () => {
  it("accepts the recorded valid narrative fixture", () => {
    const input = loadJson("valid.json");
    const result = validateNarrative(input, sampleFacts);

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.schemaVersion).toBe(2);
      expect(result.value.asIsToBe).toHaveLength(1);
      expect(result.value.readingGuide.startingPoints[0]?.path).toBe("src/auth/session.ts");
    }
  });

  it("rejects the recorded schema-invalid fixture with actionable SCHEMA_INVALID issues", () => {
    const result = validateNarrative(loadJson("schema-invalid.json"), sampleFacts);

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.issues.length).toBeGreaterThanOrEqual(3);
      expect(result.issues.every((issue) => issue.code === "SCHEMA_INVALID")).toBe(true);
      const paths = result.issues.map((issue) => issue.path);
      expect(paths).toContain("schemaVersion");
      expect(paths).toContain("summary.why");
      expect(paths).toContain("summary.evidence");
      expect(paths).toContain("asIsToBe");
    }
  });

  it("rejects the recorded missing-section fixture when summary is absent", () => {
    const result = validateNarrative(loadJson("missing-section.json"), sampleFacts);

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.issues).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ code: "SCHEMA_INVALID", path: "summary" }),
        ]),
      );
    }
  });

  it("rejects the recorded ungrounded-evidence fixture and reports every grounding failure", () => {
    const result = validateNarrative(loadJson("ungrounded-evidence.json"), sampleFacts);

    expect(result.ok).toBe(false);
    if (!result.ok) {
      const summaryPairs = result.issues.map((issue) => ({ code: issue.code, path: issue.path }));
      expect(summaryPairs).toEqual(
        expect.arrayContaining([
          { code: "EVIDENCE_PATH_NOT_FOUND", path: "summary.evidence[0].path" },
          { code: "EVIDENCE_LINE_OUT_OF_RANGE", path: "summary.evidence[1]" },
          { code: "EVIDENCE_PATH_NOT_FOUND", path: "asIsToBe[0].evidence[0].path" },
          { code: "STARTING_POINT_NOISE_FILE", path: "readingGuide.startingPoints[0].path" },
          { code: "FILE_SUMMARY_MISSING_INCLUDED", path: "readingGuide.fileSummaries" },
        ]),
      );
    }
  });
});
