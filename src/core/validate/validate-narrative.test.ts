import { describe, expect, it } from "vitest";
import type { Facts, Narrative } from "../schemas/index.js";
import { validateNarrative } from "./validate-narrative.js";

function makeFacts(): Facts {
  return {
    schemaVersion: 3,
    change: {
      repo: "example/repo",
      pullRequest: {
        number: 7,
        title: "Add validator",
        body: "Adds narrative validation",
      },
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
        exclusion: { source: "built-in", pattern: "package-lock.json" },
        changedLineRanges: [{ start: 1, end: 50 }],
      },
    ],
    verificationFiles: ["tests/validator.test.ts"],
    risks: [],
    coverage: {
      unjudged: [],
      repository: { depth: "head-and-base", sourcesRead: 1, sourcesTotal: 1 },
    },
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
    schemaVersion: 2,
    summary: {
      headline: "Validate narrative payloads against deterministic PR facts before rendering.",
      why: "Guarantee valid boards",
      approach: "Validate narrative payloads against facts",
      what: "Adds validateNarrative",
      userImpact: { hasImpact: false, description: "Internal check only" },
      evidence: [{ path: "src/validator.ts", startLine: 10, endLine: 20 }],
    },
    asIsToBe: [
      {
        topic: "Narrative validation",
        asIs: "AI narratives were not checked against PR facts before rendering.",
        toBe: "validateNarrative verifies schema compliance and evidence grounding against facts.",
        evidence: [{ path: "src/validator.ts", startLine: 10, endLine: 20 }],
        verification: { status: "uncovered" },
      },
    ],
    discrepancies: {
      unexplainedChanges: [],
      unimplementedClaims: [],
    },
    readingGuide: {
      startingPoints: [{ path: "src/validator.ts", reason: "Implements validator" }],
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

  it("reports ungrounded evidence inside asIsToBe with the exact field path", () => {
    const narrative = makeNarrative();
    narrative.asIsToBe = [
      {
        topic: "Narrative validation",
        asIs: "Previously unchecked",
        toBe: "Checked against facts",
        evidence: [
          { path: "src/missing.ts" },
          { path: "src/validator.ts", startLine: 99, endLine: 105 },
        ],
        verification: { status: "uncovered" },
      },
    ];

    const result = validateNarrative(narrative, makeFacts());
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.issues).toEqual([
        expect.objectContaining({
          code: "EVIDENCE_PATH_NOT_FOUND",
          path: "asIsToBe[0].evidence[0].path",
        }),
        expect.objectContaining({
          code: "EVIDENCE_LINE_OUT_OF_RANGE",
          path: "asIsToBe[0].evidence[1]",
        }),
      ]);
    }
  });

  it("tells the AI to cite a test the PR did not change by path alone", () => {
    const narrative = makeNarrative();
    narrative.asIsToBe[0] = {
      ...(narrative.asIsToBe[0] as Narrative["asIsToBe"][number]),
      verification: {
        status: "covered",
        evidence: [{ path: "tests/validator.test.ts", startLine: 3 }],
      },
    };

    const result = validateNarrative(narrative, makeFacts());
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.issues).toEqual([
        expect.objectContaining({
          code: "VERIFICATION_LINES_ON_UNCHANGED_FILE",
          message: expect.stringMatching(/tests\/validator\.test\.ts.*without line numbers/),
        }),
      ]);
    }
  });
});
