import { describe, expect, it } from "vitest";
import { analyzePr, buildBoard, renderBoardHtml } from "../../../src/core/index.js";
import type { Narrative } from "../../../src/core/schemas/index.js";
import { buildPr } from "../../support/builders/index.js";
import { FixedClock } from "../../support/fakes/fixed-clock.js";

function createDeterministicPr() {
  return buildPr()
    .withRepo("example/app")
    .withNumber(101)
    .withTitle("Move session tokens to HttpOnly cookies")
    .withBody("Migrates session storage to HttpOnly cookies.")
    .withAuthor("octocat")
    .withShas("aaaa1111", "bbbb2222")
    .withFiles([
      {
        path: "src/auth/session.ts",
        status: "modified",
        additions: 24,
        deletions: 10,
        patch: "@@ -10,4 +10,12 @@\n+export const cookieOpts = { httpOnly: true };\n",
      },
      {
        path: "src/auth/session.test.ts",
        status: "modified",
        additions: 1,
        deletions: 1,
        patch: "@@ -4,1 +4,1 @@\n-it('expires', run);\n+it.skip('expires', run);\n",
      },
      {
        path: "package-lock.json",
        status: "modified",
        additions: 80,
        deletions: 40,
      },
    ])
    .build();
}

const sampleNarrative: Narrative = {
  schemaVersion: 2,
  summary: {
    headline: "Signed-in sessions move from localStorage tokens to HttpOnly SameSite=Lax cookies.",
    why: "Prevent XSS access to session tokens.",
    approach: "Store tokens in HttpOnly SameSite=Lax cookies.",
    what: "Browser login now issues HttpOnly cookies instead of storing tokens in localStorage (updated in src/auth/session.ts).",
    userImpact: {
      hasImpact: true,
      description: "Signed-in users must re-authenticate once.",
    },
    evidence: [{ path: "src/auth/session.ts", startLine: 10, endLine: 20 }],
  },
  asIsToBe: [
    {
      topic: "Session token persistence",
      actor: "Signed-in browser users",
      asIs: "Tokens were stored in localStorage and exposed to browser JavaScript.",
      toBe: "Tokens are serialized into HttpOnly SameSite=Lax cookies.",
      evidence: [{ path: "src/auth/session.ts", startLine: 10, endLine: 20 }],
      verification: { status: "uncovered" },
    },
    {
      topic: "Session expiry",
      asIs: "Tokens never expired in the browser.",
      toBe: "Cookies expire after the session lifetime.",
      evidence: [{ path: "src/auth/session.ts", startLine: 10, endLine: 20 }],
      verification: { status: "covered", evidence: [{ path: "src/auth/session.test.ts" }] },
    },
  ],
  discrepancies: {
    unexplainedChanges: [
      {
        description: "Lockfile updated alongside auth code.",
        evidence: [{ path: "package-lock.json" }],
      },
    ],
    unimplementedClaims: [],
  },
  readingGuide: {
    startingPoints: [
      {
        path: "src/auth/session.ts",
        reason: "Verifies HttpOnly cookie issuance and expiration rules replacing localStorage.",
        evidence: [{ path: "src/auth/session.ts", startLine: 10, endLine: 20 }],
      },
    ],
    fileSummaries: [
      {
        path: "src/auth/session.ts",
        summary: "Switches session persistence to HttpOnly cookies.",
      },
      {
        path: "src/auth/session.test.ts",
        summary: "Skips the expiry test.",
      },
    ],
  },
  risks: [
    {
      kind: "breaking-change",
      severity: "medium",
      title: "Existing browser sessions invalidated",
      detail: "Clients with localStorage tokens will be signed out.",
      evidence: [{ path: "src/auth/session.ts", startLine: 10, endLine: 20 }],
    },
  ],
  behaviorFlow: {
    kind: "flow",
    title: "Login session storage transition",
    nodes: [
      { id: "login", label: "User Login", status: "unchanged" },
      {
        id: "cookie",
        label: "Issue HttpOnly Cookie",
        detail: "Sets HttpOnly SameSite=Lax cookie on response.",
        status: "added",
        evidence: [{ path: "src/auth/session.ts", startLine: 10, endLine: 20 }],
      },
    ],
    edges: [{ from: "login", to: "cookie", label: "authenticated", status: "added" }],
  },
};

describe("renderBoardHtml deterministic snapshots", () => {
  it("matches deterministic snapshot for full Japanese board", () => {
    const clock = new FixedClock("2026-06-15T09:30:00.000Z");
    const facts = analyzePr(createDeterministicPr());
    const board = buildBoard({
      facts,
      narrative: sampleNarrative,
      clock,
      generation: { mode: "manual", generator: "claude-code", model: "claude-sonnet" },
    });

    expect(renderBoardHtml(board, { language: "ja" })).toMatchSnapshot();
  });

  it("matches deterministic snapshot for degraded facts-only English board", () => {
    const clock = new FixedClock("2026-06-15T09:30:00.000Z");
    const facts = analyzePr(createDeterministicPr());
    const board = buildBoard({
      facts,
      narrative: null,
      clock,
      generation: { mode: "auto", generator: "github-action" },
      degradedReason: "Changed lines exceeded configured limit.",
    });

    expect(renderBoardHtml(board, { language: "en" })).toMatchSnapshot();
  });
});
