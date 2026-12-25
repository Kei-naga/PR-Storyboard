import { describe, expect, it } from "vitest";
import { buildPr } from "../../../tests/support/builders/index.js";
import { analyzePr } from "../analyze/index.js";
import type { Board, FactRiskSignal, Narrative } from "../schemas/index.js";
import { type BoardLanguage, renderBoardHtml } from "./render-html.js";

const evidence = [{ path: "src/cache.ts" }];

const facts = analyzePr(
  buildPr()
    .withFiles([
      { path: "src/cache.ts", status: "modified", additions: 1, deletions: 0 },
      { path: "src/cache.test.ts", status: "modified", additions: 1, deletions: 0 },
    ])
    .build(),
);

const covered = { status: "covered" as const, evidence: [{ path: "src/cache.test.ts" }] };

function buildNarrative(overrides: Partial<Narrative> = {}): Narrative {
  return {
    schemaVersion: 2,
    summary: {
      headline: "Lookups are cached.",
      why: "Slow",
      approach: "Cache",
      what: "Caches lookups",
      userImpact: { hasImpact: false, description: "None" },
      evidence,
    },
    asIsToBe: [{ topic: "Lookup", asIs: "Slow", toBe: "Fast", evidence, verification: covered }],
    discrepancies: { unexplainedChanges: [], unimplementedClaims: [] },
    readingGuide: {
      startingPoints: [{ path: "src/cache.ts", reason: "The cache" }],
      fileSummaries: [],
    },
    risks: [],
    ...overrides,
  };
}

const uncovered = buildNarrative({
  asIsToBe: [
    {
      topic: "Lookup",
      asIs: "Slow",
      toBe: "Fast",
      evidence,
      verification: { status: "uncovered" },
    },
  ],
});

function signal(overrides: Partial<FactRiskSignal>): FactRiskSignal {
  return {
    kind: "over-engineering",
    severity: "medium",
    title: "A signal",
    evidence,
    hardToReverse: false,
    ...overrides,
  };
}

const constraintSignal = signal({ kind: "config-env", constraint: "config" });

function render(
  narrative: Narrative | null,
  risks: ReadonlyArray<FactRiskSignal> = [],
  language: BoardLanguage = "en",
): string {
  const board: Board = {
    schemaVersion: 2,
    generatedAt: "2026-06-15T09:30:00.000Z",
    generation: { mode: narrative === null ? "facts-only" : "manual", generator: "test" },
    degraded: narrative === null,
    facts: { ...facts, risks: [...risks] },
    narrative,
  };
  return renderBoardHtml(board, { language });
}

/** The open items the overview leads with, as `[view it links to, count]`. */
function openItems(html: string): Array<[string, number]> {
  const strip = html.split('id="open-items"')[1]?.split("</section>")[0] ?? "";
  return [...strip.matchAll(/data-jump-view="(\w+)" data-open-count="(\d+)"/g)].map((match) => [
    match[1] ?? "",
    Number(match[2]),
  ]);
}

const ALL_CLEAR = 'class="calm-strip"';

describe("the lead of the overview", () => {
  it("is all clear when nothing is left to check, and says what that covers", () => {
    const html = render(buildNarrative(), [signal({ severity: "low" })]);
    expect(html).toContain(ALL_CLEAR);
    expect(html).toContain(
      "Detected no high- or medium-severity signals, PR description discrepancies, or behavior changes whose cited test is missing or weakened.",
    );
    expect(html).not.toContain('id="open-items"');
  });

  it("counts an unverified behavior change as open", () => {
    const html = render(uncovered);
    expect(html).not.toContain(ALL_CLEAR);
    expect(openItems(html)).toEqual([["checks", 1]]);
  });

  it("counts a behavior change whose verification weakened as open", () => {
    const html = render(buildNarrative(), [
      signal({
        kind: "test-disabled",
        severity: "low",
        evidence: [{ path: "src/cache.test.ts" }],
      }),
    ]);
    expect(html).not.toContain(ALL_CLEAR);
    expect(openItems(html)).toEqual([["checks", 1]]);
  });

  it("counts medium signals from facts and the AI under the view that lists them", () => {
    const aiRisk = { kind: "other" as const, severity: "medium" as const, title: "AI", detail: "" };
    const html = render(buildNarrative({ risks: [{ ...aiRisk, evidence }] }), [
      constraintSignal,
      signal({}),
    ]);
    expect(html).not.toContain(ALL_CLEAR);
    expect(openItems(html)).toEqual([
      ["checks", 1],
      ["risks", 2],
    ]);
  });

  it("never calls a facts-only board clear, because nothing judged its behavior", () => {
    const html = render(null);
    expect(html).not.toContain(ALL_CLEAR);
    expect(html).toContain("not judged on a facts-only board");
    expect(html).not.toContain("PR description discrepancies detected");
    expect(openItems(html)).toEqual([]);
    expect(openItems(render(null, [constraintSignal]))).toEqual([["checks", 1]]);
  });

  it("says the same in Japanese", () => {
    expect(render(uncovered, [], "ja")).toContain("対応する検証のない振る舞い変化: 1");
    expect(render(null, [], "ja")).toContain("事実のみのボードでは判定していません");
  });

  it("keeps listing high signals and discrepancies instead", () => {
    const html = render(uncovered, [signal({ severity: "high" })]);
    expect(html).toContain('id="attention-signals"');
    expect(html).not.toContain(ALL_CLEAR);
    expect(html).not.toContain('id="open-items"');
  });
});

describe("what the board claims about a cited test", () => {
  const checked = {
    en: "The match between a behavior change and a test is the AI's judgment. What was checked mechanically is only that each cited file is a test file present at head, and that cited lines, if any, overlap the PR's changes; not that the test checks the behavior.",
    ja: "振る舞いの変化と検証の対応付けは AI の判断です。機械で確かめたのは、挙げられたファイルが head に実在する検証ファイルであることと、行の指定があれば PR の変更範囲と重なることだけです。その検証が振る舞いを確かめているかは見ていません。",
  };

  it("attributes the match to the AI instead of calling the behavior verified", () => {
    const en = render(buildNarrative());
    expect(en).toContain("Related test cited by AI</span>");
    expect(en).not.toMatch(/\b(Unv|V)erified\b/);
    const ja = render(buildNarrative(), [], "ja");
    expect(ja).toContain("AI が対応付けた検証あり</span>");
    expect(ja).not.toMatch(/裏付け|守る検証/);
  });

  it("says next to the matches what was checked mechanically", () => {
    for (const language of ["en", "ja"] as const) {
      const section = render(buildNarrative(), [], language)
        .split('id="verification"')[1]
        ?.split("</section>")[0]
        ?.replaceAll("&#39;", "'");
      expect(section).toContain(checked[language]);
    }
  });

  it("keeps that explanation closed behind a named control, and the AI label in view", () => {
    const names = {
      en: "About how tests are matched to behavior changes",
      ja: "振る舞いの変化と検証の対応付けについて",
    };
    const matchLabels = { en: "Related test cited by AI", ja: "AI が対応付けた検証あり" };
    for (const language of ["en", "ja"] as const) {
      const section =
        render(buildNarrative(), [], language)
          .split('id="verification"')[1]
          ?.split("</section>")[0]
          ?.replaceAll("&#39;", "'") ?? "";
      // Without the `open` attribute, the browser shows only the summary at first.
      const [disclosure = ""] =
        section.match(/<details class="heading-hint">.*?<\/details>/s) ?? [];
      expect(disclosure).toContain(`<summary aria-label="${names[language]}">`);
      expect(disclosure).toContain(checked[language]);
      const alwaysShown = section.replace(disclosure, "");
      expect(alwaysShown).not.toContain(checked[language]);
      expect(alwaysShown).toContain(`${matchLabels[language]}</span>`);
    }
  });

  it("does not color a cited test as a pass", () => {
    const html = render(buildNarrative());
    expect(html).not.toMatch(/\.verification(-pill)?-covered \{[^}]*--ok/);
  });
});
