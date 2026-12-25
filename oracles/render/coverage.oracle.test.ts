/**
 * This oracle owns how the board shows the limits of its own analysis, checked on the HTML that
 * `renderBoardHtml(buildBoard(...))` returns. It owns `src/core/render/coverage.ts`.
 *
 * ```ts
 * renderBoardHtml(cleanBoard({ unjudged: [{ item: "disabling", language: "Ruby", files: ["a_test.rb"] }] }))
 * // → no all-clear; the coverage section lists "Not judged: disabled tests — Ruby (1)" with a_test.rb
 * renderBoardHtml(cleanBoard({ repository: { depth: "head-and-base", sourcesRead: 9, sourcesTotal: 9 } }))
 * // → the all-clear; the coverage section states the depth and 9 / 9
 * ```
 *
 * Why not say "all clear" and list the limits below it? A reader stops at the green strip. Where the
 * analysis did not look, finding nothing is no reason to stop.
 *
 * For every board, the coverage section shows, as facts, the depth of the analysis, how many of the
 * source files it read, and every unjudged item with its language and files; and the board says "all
 * clear" only when nothing is unjudged, both sides of the change were read, and no source file was
 * left out (issue #127; Decision by Kei-naga (GitHub Kei-naga), 2026-12-25).
 *
 * The model reads the plan and holds its own copy of the wording and of the escape table. The driver
 * reads the section back strictly and reports whatever it does not recognize, so stray text and
 * broken markup are differences.
 *
 * Limits: boards with no signals and no discrepancies, in both languages, with a narrative that
 * leaves nothing open or with none. What else withholds the all-clear, the notes beside the "none
 * detected" messages, and the styling are not checked here.
 */

import { differs, type Observation, oracleProperty, pass, violation } from "@tanstack/oracles";
import fc from "fast-check";
import { buildBoard, renderBoardHtml } from "../../src/core/render/index.js";
import type { Facts, Narrative } from "../../src/core/schemas/index.js";

const LAW = "board-shows-coverage";

// ---------------------------------------------------------------------------------------------
// The grammar: what the facts say about their coverage, on a board with nothing else to report.
// ---------------------------------------------------------------------------------------------

type Item = "syntax" | "disabling" | "assertions" | "dependency";
type Depth = "patch-only" | "head-only" | "head-and-base";

interface UnjudgedPlan {
  item: Item;
  language: string;
  files: Array<string>;
}

interface Plan {
  unjudged: Array<UnjudgedPlan>;
  depth: Depth;
  /** Source files read and left out; a patch-only analysis has neither. */
  read: number;
  left: number;
  narrated: boolean;
  language: "ja" | "en";
}

const ITEMS: ReadonlyArray<Item> = ["syntax", "disabling", "assertions", "dependency"];
const DEPTHS: ReadonlyArray<Depth> = ["patch-only", "head-only", "head-and-base"];
const HOSTILE_LANGUAGE = `.<b>&"'`;
const HOSTILE_FILE = `src/</code></li><img src=x>&"'.rb`;
// "$&" is what String.replace reads as the whole match.
const FILES = ["src/a.rb", "tests/b.rb", HOSTILE_FILE, "$&"] as const;

const planArb: fc.Arbitrary<Plan> = fc.record({
  unjudged: fc.array(
    fc.record({
      item: fc.constantFrom(...ITEMS),
      language: fc.constantFrom("Ruby", "C / C++", HOSTILE_LANGUAGE),
      files: fc.subarray([...FILES], { minLength: 1 }),
    }),
    { maxLength: 4 },
  ),
  depth: fc.constantFrom(...DEPTHS),
  read: fc.nat({ max: 3000 }),
  left: fc.oneof(fc.constant(0), fc.nat({ max: 3000 })),
  narrated: fc.boolean(),
  language: fc.constantFrom("ja" as const, "en" as const),
});

// ---------------------------------------------------------------------------------------------
// The model: what the board shows.
// ---------------------------------------------------------------------------------------------

interface View {
  allClear: boolean;
  /** One entry per coverage section on the board. */
  sections: Array<{
    source: string;
    heading: string;
    depth: string;
    depthText: string;
    sources: string;
    unjudged: Array<{ item: string; summary: string; files: Array<string> }>;
    unrecognized: string;
  }>;
}

interface Wording {
  heading: string;
  depths: Record<Depth, string>;
  sources: string;
  items: Record<Item, string>;
}

const WORDING: Record<Plan["language"], Wording> = {
  ja: {
    heading: "判定の範囲",
    depths: {
      "patch-only":
        "PR の差分だけを解析しました。変更したファイルの全体と、リポジトリのほかのファイルは読んでいません。",
      "head-only":
        "変更後のリポジトリを解析しました。変更前のコードを読めなかったので、前後の全体は比べていません。",
      "head-and-base": "変更前と変更後のリポジトリを解析しました。",
    },
    sources: "読んだソースファイル",
    items: {
      syntax: "未判定: 構文から分かる変化（export、公開 API など）",
      disabling: "未判定: テストの無効化",
      assertions: "未判定: アサーションの減少",
      dependency: "未判定: 新しい依存",
    },
  },
  en: {
    heading: "What Was Judged",
    depths: {
      "patch-only":
        "Only the PR's patch was analyzed. The changed files in full and the rest of the repository were not read.",
      "head-only":
        "The repository after the change was analyzed. The code before it could not be read, so the two were not compared in full.",
      "head-and-base": "The repository before and after the change was analyzed.",
    },
    sources: "Source files read",
    items: {
      syntax: "Not judged: changes seen in the syntax (exports, public API)",
      disabling: "Not judged: disabled tests",
      assertions: "Not judged: removed assertions",
      dependency: "Not judged: new dependencies",
    },
  },
};

const ENTITIES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};
const escaped = (text: string): string => [...text].map((ch) => ENTITIES[ch] ?? ch).join("");

const looksEverywhere = (plan: Plan): boolean =>
  plan.unjudged.length === 0 && plan.depth === "head-and-base" && plan.left === 0;

function model(plan: Plan): View {
  const wording = WORDING[plan.language];
  return {
    allClear: plan.narrated && looksEverywhere(plan),
    sections: [
      {
        source: "fact",
        heading: wording.heading,
        depth: plan.depth,
        depthText: escaped(wording.depths[plan.depth]),
        sources:
          plan.depth === "patch-only"
            ? "none"
            : `${wording.sources}: ${plan.read} / ${plan.read + plan.left}`,
        unjudged: plan.unjudged.map(({ item, language, files }) => ({
          item,
          summary: `${wording.items[item]} — ${escaped(language)} (${files.length})`,
          files: files.map(escaped),
        })),
        unrecognized: "",
      },
    ],
  };
}

// ---------------------------------------------------------------------------------------------
// The driver: renders the board and reads the lead and the coverage section back.
// ---------------------------------------------------------------------------------------------

function toFacts({ unjudged, depth, read, left }: Plan): Facts {
  return {
    schemaVersion: 3,
    change: {
      repo: "example/app",
      pullRequest: {
        number: 127,
        title: "Change files",
        body: "",
      },
      baseSha: "1111111",
      headSha: "2222222",
    },
    files: [
      {
        path: "src/a.ts",
        status: "modified",
        additions: 1,
        deletions: 1,
        classification: "included",
        changedLineRanges: [],
      },
    ],
    verificationFiles: ["src/a.test.ts"],
    risks: [],
    coverage: {
      unjudged,
      repository:
        depth === "patch-only"
          ? { depth }
          : { depth, sourcesRead: read, sourcesTotal: read + left },
    },
    stats: {
      totalFiles: 1,
      includedFiles: 1,
      excludedFiles: 0,
      totalAdditions: 1,
      totalDeletions: 1,
      truncated: false,
    },
  };
}

const evidence = [{ path: "src/a.ts" }];

/** A narrative that leaves nothing open, so only the coverage can withhold the all-clear. */
const NARRATIVE: Narrative = {
  schemaVersion: 2,
  summary: {
    headline: "Lookups are cached.",
    why: "Slow",
    approach: "Cache",
    what: "Caches lookups",
    userImpact: { hasImpact: false, description: "None" },
    evidence,
  },
  asIsToBe: [
    {
      topic: "Lookup",
      asIs: "Slow",
      toBe: "Fast",
      evidence,
      verification: { status: "covered", evidence: [{ path: "src/a.test.ts" }] },
    },
  ],
  discrepancies: { unexplainedChanges: [], unimplementedClaims: [] },
  readingGuide: {
    startingPoints: [{ path: "src/a.ts", reason: "The cache" }],
    fileSummaries: [],
  },
  risks: [],
};

function readSection(attributes: string, body: string): View["sections"][number] {
  const section: View["sections"][number] = {
    source: / data-source="([^"]*)"/.exec(attributes)?.[1] ?? "none",
    heading: "none",
    depth: "none",
    depthText: "none",
    sources: "none",
    unjudged: [],
    unrecognized: "",
  };
  section.unrecognized = body
    .replace(
      /<div class="section-head">\s*<h2>([^<]*) <span class="badge badge-fact" data-source="fact">[^<]*<\/span><\/h2>\s*<\/div>/,
      (_match, heading: string) => {
        section.heading = heading;
        return "";
      },
    )
    .replace(/<p data-depth="([^"]*)">([^<]*)<\/p>/, (_match, depth: string, text: string) => {
      section.depth = depth;
      section.depthText = text;
      return "";
    })
    .replace(/<p data-sources>([^<]*)<\/p>/, (_match, sources: string) => {
      section.sources = sources;
      return "";
    })
    .replace(
      /<li data-unjudged="([^"]*)"><details><summary>([^<]*)<\/summary><ul>((?:<li><code>[^<]*<\/code><\/li>)+)<\/ul><\/details><\/li>/g,
      (_match, item: string, summary: string, list: string) => {
        const files = [...list.matchAll(/<code>([^<]*)<\/code>/g)].map((code) => code[1] ?? "");
        section.unjudged.push({ item, summary, files });
        return "";
      },
    )
    .replace(/<ul class="unjudged-list">\s*<\/ul>/, () =>
      section.unjudged.length > 0 ? "" : "empty list",
    )
    .trim();
  return section;
}

function drive(plan: Plan, observe: (checkpoint: string, value: unknown) => void): void {
  try {
    const board = buildBoard({
      facts: toFacts(plan),
      narrative: plan.narrated ? NARRATIVE : null,
      clock: { now: () => new Date("2026-12-25T00:00:00.000Z") },
      generation: { mode: plan.narrated ? "manual" : "facts-only", generator: "oracle" },
    });
    const html = renderBoardHtml(board, { language: plan.language });
    observe("view", {
      allClear: html.includes('class="calm-strip"'),
      sections: [
        ...html.matchAll(/<section class="card" id="coverage"([^>]*)>(.*?)<\/section>/gs),
      ].map((match) => readSection(match[1] ?? "", match[2] ?? "")),
    });
  } catch (error) {
    observe("threw", error instanceof Error ? `${error.name}: ${error.message}` : String(error));
  }
}

function check(observations: ReadonlyArray<Observation>, expected: View) {
  const threw = observations.find((obs) => obs.checkpoint === "threw");
  if (threw !== undefined) {
    return violation("threw", `production threw: ${String(threw.value)}`, LAW, {
      actual: threw.value,
      expected: "no throw",
    });
  }
  const seen = observations.find((obs) => obs.checkpoint === "view")?.value ?? "no observation";
  return differs("view", LAW, seen, expected, "the board differed from the model") ?? pass;
}

// ---------------------------------------------------------------------------------------------
// Constructions.
// ---------------------------------------------------------------------------------------------

const FULL: Plan = {
  unjudged: [],
  depth: "head-and-base",
  read: 9,
  left: 0,
  narrated: true,
  language: "en",
};

const RUBY: UnjudgedPlan = { item: "disabling", language: "Ruby", files: ["tests/b.rb"] };

interface Construction {
  state: string;
  plan: Plan;
  holds: (plan: Plan) => boolean;
}

const CASES: ReadonlyArray<Construction> = [
  {
    state: "everything judged",
    plan: FULL,
    holds: (plan) => plan.narrated && looksEverywhere(plan),
  },
  {
    state: "everything judged without a narrative",
    plan: { ...FULL, narrated: false },
    holds: (plan) => !plan.narrated && looksEverywhere(plan),
  },
  {
    state: "only an item unjudged",
    plan: { ...FULL, unjudged: [RUBY] },
    holds: (plan) =>
      plan.narrated && plan.unjudged.length > 0 && looksEverywhere({ ...plan, unjudged: [] }),
  },
  {
    state: "only the base missing",
    plan: { ...FULL, depth: "head-only" },
    holds: (plan) =>
      plan.narrated &&
      plan.depth === "head-only" &&
      looksEverywhere({ ...plan, depth: "head-and-base" }),
  },
  {
    state: "only the patch analyzed",
    plan: { ...FULL, depth: "patch-only" },
    holds: (plan) =>
      plan.narrated &&
      plan.depth === "patch-only" &&
      looksEverywhere({ ...plan, depth: "head-and-base" }),
  },
  {
    state: "only a source file left out",
    plan: { ...FULL, left: 1 },
    holds: (plan) => plan.narrated && plan.left > 0 && looksEverywhere({ ...plan, left: 0 }),
  },
  {
    state: "text holding markup",
    plan: {
      ...FULL,
      unjudged: [{ item: "syntax", language: HOSTILE_LANGUAGE, files: [HOSTILE_FILE, "$&"] }],
    },
    holds: (plan) =>
      plan.unjudged.some(
        ({ language, files }) => language === HOSTILE_LANGUAGE && files.includes(HOSTILE_FILE),
      ),
  },
  ...(["ja", "en"] as const).flatMap((language) =>
    DEPTHS.map((depth) => ({
      state: `every item at ${depth} in ${language}`,
      plan: {
        ...FULL,
        depth,
        language,
        left: 3,
        unjudged: ITEMS.map((item) => ({ ...RUBY, item })),
      },
      holds: (plan: Plan) =>
        plan.depth === depth &&
        plan.language === language &&
        ITEMS.every((item) => plan.unjudged.some((entry) => entry.item === item)),
    })),
  ),
];

oracleProperty({
  id: LAW,
  owns: ["src/core/render/coverage.ts"],
  law: {
    statement:
      "For every board, the coverage section shows, as facts, the depth of the analysis, how many of the source files it read, and every unjudged item with its language and files, escaped; and the board says all clear only when nothing is unjudged, both sides of the change were read, and no source file was left out.",
    authority:
      "docs/adr/0026-language-support-tiers.md; issue #127; Decision by Kei-naga (GitHub Kei-naga), 2026-12-25: the board tells what was not judged apart from what was not found, and withholds the all-clear while anything is unjudged, the analysis is shallow, or files were cut",
    limits:
      "Boards with no signals and no discrepancies, in Japanese and English, with a narrative that leaves nothing open or with none. What else withholds the all-clear, the notes beside the none-detected messages, and the styling are not checked.",
  },
  histories: {
    arbitrary: planArb,
    runs: 60,
    fixedSeeds: [127],
    states: CASES.map((c) => c.state),
    constructed: CASES.map(({ state, plan }) => ({
      name: state,
      enters: [state],
      build: (): Plan => plan,
    })),
  },
  model,
  reached: (plan) => CASES.filter((c) => c.holds(plan)).map((c) => c.state),
  driver: drive,
  check: (_plan, observations, expected) => check(observations, expected),
  calibrations: [
    ...["only an item unjudged", "only the base missing", "only a source file left out"].map(
      (state) => ({
        name: `rejects an all-clear with ${state}`,
        law: LAW,
        history: { constructed: state },
        driver: (plan: Plan, observe: (checkpoint: string, value: unknown) => void) => {
          observe("view", { ...model(plan), allClear: true });
        },
      }),
    ),
    {
      name: "rejects a board that drops what was not judged",
      law: LAW,
      history: { constructed: "only an item unjudged" },
      driver: (plan, observe) => {
        const view = model(plan);
        observe("view", {
          ...view,
          sections: view.sections.map((section) => ({ ...section, unjudged: [] })),
        });
      },
    },
    {
      name: "rejects text shown without escaping",
      law: LAW,
      history: { constructed: "text holding markup" },
      driver: (plan, observe) => {
        const view = model(plan);
        observe("view", {
          ...view,
          sections: view.sections.map((section) => ({
            ...section,
            unjudged: section.unjudged.map((entry) => ({ ...entry, files: [HOSTILE_FILE, "$&"] })),
          })),
        });
      },
    },
  ],
});
