import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { FixedClock } from "../../../tests/support/fakes/fixed-clock.js";
import type { Facts, GenerationInfo, Narrative } from "../schemas/index.js";
import { buildBoard } from "./build-board.js";

function factsOf(truncated: boolean): Facts {
  return {
    schemaVersion: 3,
    change: {
      repo: "example/app",
      pullRequest: {
        number: 10,
        title: "Render board HTML",
        body: "Adds board renderer",
      },
      baseSha: "aaaa111",
      headSha: "bbbb222",
    },
    files: [
      {
        path: "src/render.ts",
        status: "added",
        additions: 40,
        deletions: 0,
        classification: "included",
        changedLineRanges: [{ start: 1, end: 40 }],
      },
    ],
    verificationFiles: [],
    risks: [],
    coverage: {
      unjudged: [],
      repository: { depth: "head-and-base", sourcesRead: 1, sourcesTotal: 1 },
    },
    stats: {
      totalFiles: 1,
      includedFiles: 1,
      excludedFiles: 0,
      totalAdditions: 40,
      totalDeletions: 0,
      truncated,
    },
  };
}

const evidence = [{ path: "src/render.ts", startLine: 1, endLine: 40 }];
const narrative: Narrative = {
  schemaVersion: 2,
  summary: {
    headline: "Render a self-contained HTML board from facts and narrative.",
    why: "Provide a readable PR overview",
    approach: "Render self-contained HTML with inline SVG",
    what: "Produces a board view with behavior-first sections",
    userImpact: { hasImpact: false, description: "New internal board view" },
    evidence,
  },
  asIsToBe: [
    {
      topic: "Board rendering",
      actor: "Reviewer",
      asIs: "No HTML board renderer existed.",
      toBe: "Renders a self-contained HTML board.",
      evidence,
      verification: { status: "uncovered" },
    },
  ],
  discrepancies: { unexplainedChanges: [], unimplementedClaims: [] },
  readingGuide: {
    startingPoints: [{ path: "src/render.ts", reason: "Board template" }],
    fileSummaries: [{ path: "src/render.ts", summary: "Renders board HTML" }],
  },
  risks: [],
};

const planArb = fc.record({
  truncated: fc.boolean(),
  hasNarrative: fc.boolean(),
  mode: fc.constantFrom("auto" as const, "manual" as const),
  model: fc.option(fc.constant("claude-model"), { nil: undefined }),
  degradedReason: fc.option(fc.constant("Custom limit exceeded"), { nil: undefined }),
  epochMs: fc.integer({ min: 1_700_000_000_000, max: 1_900_000_000_000 }),
});

describe("buildBoard", () => {
  it("keeps the narrative only for an untruncated PR, and degrades to facts only otherwise", () => {
    fc.assert(
      fc.property(planArb, (plan) => {
        const facts = factsOf(plan.truncated);
        const generation: GenerationInfo = {
          mode: plan.mode,
          generator: "behavvy-cli",
          ...(plan.model !== undefined ? { model: plan.model } : {}),
        };
        const board = buildBoard({
          facts,
          narrative: plan.hasNarrative ? narrative : null,
          clock: new FixedClock(new Date(plan.epochMs)),
          generation,
          ...(plan.degradedReason !== undefined ? { degradedReason: plan.degradedReason } : {}),
        });

        expect(board.schemaVersion).toBe(3);
        expect(board.generatedAt).toBe(new Date(plan.epochMs).toISOString());
        expect(board.facts).toEqual(facts);
        if (plan.truncated || !plan.hasNarrative) {
          expect(board.degraded).toBe(true);
          expect(board.narrative).toBeNull();
          expect(board.generation).toEqual({ mode: "facts-only", generator: "behavvy-cli" });
          expect(board.degradedReason?.trim()).toBeTruthy();
          if (plan.degradedReason !== undefined) {
            expect(board.degradedReason).toBe(plan.degradedReason);
          }
        } else {
          expect(board.degraded).toBe(false);
          expect(board.narrative).toEqual(narrative);
          expect(board.generation).toEqual(generation);
          expect(board).not.toHaveProperty("degradedReason");
        }
      }),
      { seed: 42, numRuns: 200 },
    );
  });
});
