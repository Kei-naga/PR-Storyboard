import { describe, expect, it } from "vitest";
import type { Facts, Narrative } from "../schemas/index.js";
import { validateNarrative } from "./validate-narrative.js";

function makeFacts(): Facts {
  return {
    schemaVersion: 1,
    pr: {
      repo: "example/repo",
      number: 7,
      title: "Add validator",
      body: "Adds narrative validation",
      baseSha: "abc1234",
      headSha: "def5678",
    },
    files: [
      {
        path: "src/validator.ts",
        status: "added",
        additions: 40,
        deletions: 0,
        classification: "included",
        changedLineRanges: [{ start: 10, end: 20 }],
      },
      {
        path: "package-lock.json",
        status: "modified",
        additions: 50,
        deletions: 10,
        classification: "noise",
        exclusionReason: "lockfile",
        changedLineRanges: [{ start: 1, end: 50 }],
      },
    ],
    risks: [],
    stats: {
      totalFiles: 2,
      includedFiles: 1,
      excludedFiles: 1,
      totalAdditions: 90,
      totalDeletions: 10,
      truncated: false,
    },
  };
}

function makeNarrative(): Narrative {
  return {
    schemaVersion: 1,
    summary: {
      why: "Guarantee valid boards",
      approach: "Validate narrative payloads against facts",
      what: "Adds validateNarrative",
      userImpact: { hasImpact: false, description: "Internal check only" },
      evidence: [{ path: "src/validator.ts", startLine: 10, endLine: 20 }],
    },
    discrepancies: {
      undocumentedChanges: [],
      unimplementedClaims: [],
    },
    readingGuide: {
      mustRead: [{ path: "src/validator.ts", reason: "Implements validator" }],
      fileSummaries: [{ path: "src/validator.ts", summary: "Adds narrative validation" }],
    },
    risks: [],
  };
}

describe("validateNarrative", () => {
  it("accepts a grounded narrative and preserves its fields", () => {
    const narrative = makeNarrative();
    const result = validateNarrative(narrative, makeFacts());

    expect(result).toEqual({ ok: true, value: narrative });
  });

  it("includes missing file path in actionable error message when fileSummaries omits an included file", () => {
    const narrative = makeNarrative();
    narrative.readingGuide.fileSummaries = [];

    const result = validateNarrative(narrative, makeFacts());
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.issues).toEqual([
        expect.objectContaining({
          code: "FILE_SUMMARY_MISSING_INCLUDED",
          path: "readingGuide.fileSummaries",
          message: expect.stringContaining("src/validator.ts"),
        }),
      ]);
    }
  });
});
