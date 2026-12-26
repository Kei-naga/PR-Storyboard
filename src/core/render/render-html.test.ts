import { describe, expect, it } from "vitest";
import { buildPr } from "../../../tests/support/builders/index.js";
import { analyzePr } from "../analyze/index.js";
import type { Board, FactRiskSignal, Facts, Narrative } from "../schemas/index.js";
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

type AbstractionSignal = Extract<FactRiskSignal, { kind: "over-engineering" }>;

/** A signal that belongs to no group of the checks view. */
function signal(overrides: Partial<AbstractionSignal>): FactRiskSignal {
  return {
    kind: "over-engineering",
    severity: "medium",
    path: "src/cache.ts",
    name: "Port",
    abstraction: "interface",
    implementation: { path: "src/cache.ts", name: "Adapter" },
    evidence,
    hardToReverse: false,
    ...overrides,
  };
}

const constraintSignal: FactRiskSignal = {
  kind: "config-env",
  severity: "medium",
  path: ".env",
  subject: "environment",
  evidence,
  constraint: "config",
  hardToReverse: false,
};

/** Coverage that leaves nothing out, so a test of another rule is not decided by it. */
const everythingJudged: Facts["coverage"] = {
  unjudged: [],
  repository: { depth: "head-and-base", sourcesRead: 2, sourcesTotal: 2 },
};

function render(
  narrative: Narrative | null,
  risks: ReadonlyArray<FactRiskSignal> = [],
  language: BoardLanguage = "en",
  coverage: Facts["coverage"] = everythingJudged,
  latestUrl?: string,
): string {
  const board: Board = {
    schemaVersion: 3,
    generatedAt: "2026-06-15T09:30:00.000Z",
    generation: { mode: narrative === null ? "facts-only" : "manual", generator: "test" },
    degraded: narrative === null,
    facts: { ...facts, risks: [...risks], coverage },
    narrative,
  };
  return renderBoardHtml(board, { language, latestUrl });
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
      {
        kind: "test-disabled",
        severity: "low",
        path: "src/cache.test.ts",
        added: 1,
        removed: 0,
        evidence: [{ path: "src/cache.test.ts" }],
        hardToReverse: false,
      },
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

describe("a board that did not judge everything", () => {
  const patchOnly: Facts["coverage"] = { unjudged: [], repository: { depth: "patch-only" } };
  const notes = (html: string) =>
    [...html.matchAll(/<section class="card" id="([\w-]+)"(.*?)<\/section>/gs)]
      .filter((section) => section[2]?.includes("Not everything was judged →"))
      .map((section) => section[1]);

  it("leads with what the silence covers instead of an all-clear", () => {
    const html = render(buildNarrative(), [], "en", patchOnly);
    expect(html).toContain("In what was judged, no high- or medium-severity signals");
    expect(render(buildNarrative(), [], "ja", patchOnly)).toContain("判定した範囲では、");
    expect(openItems(html)).toEqual([]);
  });

  it("still leads with the open items when there are any", () => {
    const html = render(uncovered, [], "en", patchOnly);
    expect(html).toContain("but these items remain");
    expect(openItems(html)).toEqual([["checks", 1]]);
  });

  it("shows a count of none as good only when everything was judged", () => {
    const good = (html: string) => html.split('<span class="kpi-value kpi-ok">0</span>').length - 1;
    const muted = (html: string) =>
      html.split('<span class="kpi-value kpi-muted">0</span>').length - 1;
    const partly = render(buildNarrative(), [], "en", patchOnly);
    const fully = render(buildNarrative());

    expect(muted(partly)).toBe(2);
    expect(muted(fully)).toBe(0);
    expect(good(fully)).toBe(good(partly) + 2);
  });

  it("says so beside each message that nothing was detected", () => {
    expect(notes(render(buildNarrative(), [], "en", patchOnly))).toEqual([
      "verification-changes",
      "constraint-changes",
      "risks",
    ]);
    expect(notes(render(buildNarrative(), [constraintSignal], "en", patchOnly))).toEqual([
      "verification-changes",
      "risks",
    ]);
    expect(notes(render(buildNarrative()))).toEqual([]);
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

describe("inline code in the AI's text", () => {
  const narrative = buildNarrative({
    summary: {
      headline: "`headline`",
      why: "`why`",
      approach: "`approach`",
      what: "`what`",
      userImpact: { hasImpact: true, description: "`impact`" },
      evidence,
    },
    asIsToBe: [
      {
        topic: "`topic`",
        actor: "`actor`",
        asIs: "`as-is`",
        toBe: "`to-be`",
        evidence,
        verification: covered,
      },
    ],
    discrepancies: {
      unexplainedChanges: [{ description: "`unexplained`", evidence }],
      unimplementedClaims: [{ description: "`unimplemented`", evidence }],
    },
    readingGuide: {
      startingPoints: [{ path: "src/cache.ts", reason: "`reason`" }],
      fileSummaries: [{ path: "src/cache.ts", summary: "`file-summary`" }],
    },
    risks: [
      { kind: "other", severity: "high", title: "`risk-title`", detail: "`risk-detail`", evidence },
    ],
    behaviorFlow: {
      kind: "flow",
      title: "`flow-title`",
      nodes: [
        { id: "a", label: "`node-label`", detail: "`node-detail`", status: "added" },
        { id: "b", label: "B", status: "added" },
      ],
      edges: [{ from: "a", to: "b", status: "added" }],
    },
  });

  it("is shown as code wherever the text is read", () => {
    const html = render(narrative);
    const shown = new Set([...html.matchAll(/<code>([a-z-]+)<\/code>/g)].map((match) => match[1]));
    expect([...shown].sort()).toEqual(
      [
        "actor",
        "approach",
        "as-is",
        "file-summary",
        "flow-title",
        "headline",
        "impact",
        "node-detail",
        "node-label",
        "reason",
        "risk-detail",
        "risk-title",
        // The directory of the changed files on the module map.
        "src",
        "to-be",
        "topic",
        "unexplained",
        "unimplemented",
        "what",
        "why",
      ].sort(),
    );
  });

  it("stays in one run of text in a heading that lays its children out in a row", () => {
    const html = render(narrative);
    expect(html).toContain('<h3 class="comparison-topic"><span><code>topic</code></span></h3>');
    expect(html).toContain('<h3 class="flow-title"><span><code>flow-title</code></span></h3>');
  });

  it("puts no tag inside an attribute", () => {
    expect(render(narrative)).toContain('data-file-summary="`file-summary`"');
  });

  it("leaves a backtick in a fact as it is", () => {
    const html = render(buildNarrative(), [signal({ severity: "high", path: "src/`a`.ts" })]);
    expect(html).toContain("in src/`a`.ts</strong>");
  });
});

describe("the wording of deterministic signals", () => {
  const signals: Array<FactRiskSignal> = [
    {
      kind: "test-deletion",
      severity: "high",
      path: "src/cache.test.ts",
      deletedImplementations: ["src/cache.ts"],
      evidence: [{ path: "src/cache.test.ts" }],
      hardToReverse: false,
    },
    signal({}),
  ];

  it("follows the language of the board everywhere a signal is shown", () => {
    const ja = render(buildNarrative(), signals, "ja");
    // The attention callout, the verification view and the behavior whose test it weakens.
    expect(ja.split("テストファイルを削除: src/cache.test.ts").length - 1).toBeGreaterThan(2);
    expect(ja).toContain("実装も削除: src/cache.ts");
    expect(ja).toContain("実装が 1 つしかない抽象「Port」を追加: src/cache.ts");
    expect(ja).not.toMatch(/Test file deleted|Implementation also deleted|Single-implementation/);

    const en = render(buildNarrative(), signals, "en");
    expect(en).toContain("Test file deleted: src/cache.test.ts");
    expect(en).not.toContain("テストファイルを削除");
  });
});

describe("the link to the latest board", () => {
  const renderWithLatest = (latestUrl: string) =>
    render(buildNarrative(), [], "en", everythingJudged, latestUrl);

  it.each(["../../pr-7/", "https://example.github.io/app/pr-7/"])("leads to %s", (url) => {
    expect(renderWithLatest(url)).toContain(`<a href="${url}">Open the latest board</a>`);
  });

  it.each([
    "javascript:alert(1)",
    " JavaScript:alert(1)",
    "java\nscript:alert(1)",
    "data:text/html,x",
    "https://",
    "https:evil.example",
    "//evil.example/",
    "/\\evil.example/",
    "",
    " ",
  ])("is left out for the unsafe address %j", (url) => {
    expect(renderWithLatest(url)).not.toContain("Open the latest board");
  });
});
