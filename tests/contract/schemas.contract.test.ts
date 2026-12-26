import { describe, expect, it } from "vitest";
import {
  AsIsToBeItemSchema,
  BehaviorFlowSchema,
  BoardSchema,
  CoverageSchema,
  FactFileSchema,
  FactsSchema,
  getBoardJsonSchema,
  getFactsJsonSchema,
  getNarrativeJsonSchema,
  getPrDataJsonSchema,
  LineRangeSchema,
  NARRATIVE_SCHEMA_VERSION,
  NarrativeSchema,
  PrDataSchema,
  ReadingGuideSchema,
  SCHEMA_VERSION,
} from "../../src/core/schemas/index.js";

describe("Core Zod schemas and JSON Schema generation", () => {
  it("generates JSON Schema documents that pin the schemaVersion of pr, facts, narrative, and board", () => {
    const schemas = [
      { doc: getPrDataJsonSchema(), version: SCHEMA_VERSION },
      { doc: getFactsJsonSchema(), version: SCHEMA_VERSION },
      { doc: getNarrativeJsonSchema(), version: NARRATIVE_SCHEMA_VERSION },
      { doc: getBoardJsonSchema(), version: SCHEMA_VERSION },
    ];

    for (const { doc, version } of schemas) {
      expect(doc.type).toBe("object");
      expect(doc.additionalProperties).toBe(false);
      const props = doc.properties as Record<string, Record<string, unknown>>;
      expect(props.schemaVersion).toEqual({ type: "number", const: version });
    }
  });

  it("exposes required narrative sections and startingPoints maxItems=5 in Narrative JSON Schema", () => {
    const doc = getNarrativeJsonSchema();
    expect(doc.required).toEqual(
      expect.arrayContaining([
        "schemaVersion",
        "summary",
        "asIsToBe",
        "discrepancies",
        "readingGuide",
        "risks",
      ]),
    );

    const props = doc.properties as Record<string, Record<string, unknown>>;
    const asIsToBe = props.asIsToBe as { minItems: number };
    expect(asIsToBe.minItems).toBe(1);
    const readingGuide = props.readingGuide as {
      properties: { startingPoints: { maxItems: number } };
    };
    expect(readingGuide.properties.startingPoints.maxItems).toBe(5);
  });

  it("parses valid PrData and Board documents with explicit timezone generatedAt", () => {
    const pr = PrDataSchema.parse({
      schemaVersion: 3,
      repo: "example/app",
      pullRequest: {
        number: 1,
        title: "Init",
        body: "",
      },
      baseSha: "aaa",
      headSha: "bbb",
      commits: [{ sha: "bbb", message: "Initial commit" }],
      files: [
        {
          path: "src/index.ts",
          status: "added",
          additions: 10,
          deletions: 0,
        },
      ],
    });
    expect(pr.schemaVersion).toBe(3);

    const facts = FactsSchema.parse({
      schemaVersion: 3,
      change: {
        repo: pr.repo,
        pullRequest: pr.pullRequest,
        baseSha: pr.baseSha,
        headSha: pr.headSha,
      },
      files: [
        {
          path: "src/index.ts",
          status: "added",
          additions: 10,
          deletions: 0,
          classification: "included",
          changedLineRanges: [{ start: 1, end: 10 }],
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
        totalAdditions: 10,
        totalDeletions: 0,
        truncated: false,
      },
    });

    const narrative = NarrativeSchema.parse({
      schemaVersion: 2,
      summary: {
        headline: "Initial package entry point is exported from src/index.ts.",
        why: "Bootstrap package",
        approach: "Add entry point",
        what: "Creates src/index.ts",
        userImpact: { hasImpact: false, description: "Initial release" },
        evidence: [{ path: "src/index.ts", startLine: 1, endLine: 10 }],
      },
      asIsToBe: [
        {
          topic: "Package entry point",
          asIs: "No entry point module existed yet.",
          toBe: "Provides src/index.ts as the package entry point.",
          evidence: [{ path: "src/index.ts", startLine: 1, endLine: 10 }],
          verification: { status: "uncovered" },
        },
      ],
      discrepancies: { unexplainedChanges: [], unimplementedClaims: [] },
      readingGuide: {
        startingPoints: [{ path: "src/index.ts", reason: "Entry point" }],
        fileSummaries: [{ path: "src/index.ts", summary: "Adds entry point" }],
      },
      risks: [],
    });

    const board = BoardSchema.parse({
      schemaVersion: 3,
      generatedAt: "2026-01-01T00:00:00.000Z",
      generation: { mode: "manual", generator: "claude-code", model: "claude-sonnet" },
      degraded: false,
      facts,
      narrative,
    });
    expect(board.degraded).toBe(false);
    expect(board.narrative?.summary.why).toBe("Bootstrap package");
  });

  it("says what to do about data an earlier version saved", () => {
    const result = PrDataSchema.safeParse({ schemaVersion: 2 });

    expect(result.error?.issues.find(({ path }) => path[0] === "schemaVersion")?.message).toBe(
      "Unsupported schemaVersion: expected 3. Data saved by another version of Behavvy is not converted; collect and analyze the change again.",
    );
  });

  it("rejects inverted LineRange (start > end) directly and inside FactsSchema while accepting start <= end", () => {
    expect(LineRangeSchema.safeParse({ start: 10, end: 10 }).success).toBe(true);
    expect(LineRangeSchema.safeParse({ start: 10, end: 25 }).success).toBe(true);

    const inverted = LineRangeSchema.safeParse({ start: 25, end: 10 });
    expect(inverted.success).toBe(false);
    if (!inverted.success) {
      expect(inverted.error.issues[0]?.path).toEqual(["end"]);
    }

    const factsWithInvertedRange = FactsSchema.safeParse({
      schemaVersion: 3,
      change: {
        repo: "example/app",
        pullRequest: {
          number: 1,
          title: "Init",
          body: "",
        },
        baseSha: "aaa",
        headSha: "bbb",
      },
      files: [
        {
          path: "src/index.ts",
          status: "modified",
          additions: 5,
          deletions: 1,
          classification: "included",
          changedLineRanges: [{ start: 30, end: 12 }],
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
        totalAdditions: 5,
        totalDeletions: 1,
        truncated: false,
      },
    });
    expect(factsWithInvertedRange.success).toBe(false);
  });

  it("re-exports ReadingGuideSchema, AsIsToBeItemSchema, and BehaviorFlowSchema from the schemas barrel", () => {
    const parsed = ReadingGuideSchema.parse({
      startingPoints: [{ path: "src/index.ts", reason: "Entry point" }],
      fileSummaries: [{ path: "src/index.ts", summary: "Adds entry point" }],
    });
    expect(parsed.startingPoints).toHaveLength(1);

    const contrast = AsIsToBeItemSchema.parse({
      topic: "Token storage",
      actor: "Browser user",
      asIs: "Stored in localStorage",
      toBe: "Stored in HttpOnly cookie",
      evidence: [{ path: "src/index.ts" }],
      verification: { status: "uncovered" },
    });
    expect(contrast.topic).toBe("Token storage");
    expect(contrast.actor).toBe("Browser user");

    const flow = BehaviorFlowSchema.parse({
      kind: "state",
      title: "Session lifecycle",
      nodes: [
        { id: "anon", label: "Anonymous", status: "unchanged" },
        { id: "cookie", label: "HttpOnly Cookie", status: "added" },
      ],
      edges: [{ from: "anon", to: "cookie", label: "login", status: "added" }],
    });
    expect(flow.nodes).toHaveLength(2);
  });

  it("rejects duplicate file paths in FactsSchema", () => {
    const result = FactsSchema.safeParse({
      schemaVersion: 3,
      change: {
        repo: "example/app",
        pullRequest: {
          number: 1,
          title: "Init",
          body: "",
        },
        baseSha: "aaa",
        headSha: "bbb",
      },
      files: [
        {
          path: "src/index.ts",
          status: "modified",
          additions: 5,
          deletions: 1,
          classification: "included",
          changedLineRanges: [{ start: 1, end: 5 }],
        },
        {
          path: "src/index.ts",
          status: "modified",
          additions: 2,
          deletions: 0,
          classification: "noise",
          exclusion: { source: "built-in" },
          changedLineRanges: [],
        },
      ],
      verificationFiles: [],
      risks: [],
      coverage: {
        unjudged: [],
        repository: { depth: "head-and-base", sourcesRead: 1, sourcesTotal: 1 },
      },
      stats: {
        totalFiles: 2,
        includedFiles: 1,
        excludedFiles: 1,
        totalAdditions: 7,
        totalDeletions: 1,
        truncated: false,
      },
    });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues[0]?.path).toEqual(["files"]);
    }
  });

  it("ties a noise file to the rule that excluded it", () => {
    const accepts = (classification: string, exclusion?: unknown) =>
      FactFileSchema.safeParse({
        path: "dist/app.js",
        status: "modified",
        additions: 1,
        deletions: 0,
        classification,
        ...(exclusion === undefined ? {} : { exclusion }),
        changedLineRanges: [],
      }).success;
    const exclusion = { source: "config", pattern: "dist/**" };

    expect(accepts("noise", exclusion)).toBe(true);
    expect(accepts("included")).toBe(true);
    expect(accepts("noise")).toBe(false);
    expect(accepts("included", exclusion)).toBe(false);
  });

  it("rejects coverage that contradicts itself", () => {
    const accepts = (repository: unknown, unjudged: Array<unknown> = []) =>
      CoverageSchema.safeParse({ unjudged, repository }).success;
    const patchOnly = { depth: "patch-only" };

    expect(accepts(patchOnly)).toBe(true);
    expect(accepts({ depth: "head-only", sourcesRead: 1, sourcesTotal: 1 })).toBe(true);
    expect(accepts({ depth: "head-only", sourcesRead: 2, sourcesTotal: 1 })).toBe(false);
    expect(accepts({ ...patchOnly, sourcesRead: 1, sourcesTotal: 1 })).toBe(false);
    expect(accepts({ depth: "head-and-base" })).toBe(false);
    expect(accepts(patchOnly, [{ item: "syntax", language: "Ruby", files: [] }])).toBe(false);
  });
});
