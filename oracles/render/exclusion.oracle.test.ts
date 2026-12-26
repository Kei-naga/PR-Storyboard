/**
 * This oracle owns how the board shows the files left out of the analysis, checked on the list of
 * excluded files in the HTML that `renderBoardHtml(buildBoard(...))` returns. It owns
 * `src/core/render/exclusion.ts`.
 *
 * ```ts
 * renderBoardHtml(boardWhere("f0.ts", { source: "config", pattern: "examples/**" }))
 * // → the row of f0.ts names .behavvy.yml: <code>examples/**</code>
 * renderBoardHtml(boardWhere("f0.ts", { source: "built-in" }))
 * // → the row names the built-in rule and, having no glob, the marker in the file
 * ```
 *
 * Why does each row name a rule and its source, not a reason such as "generated"? A reader who
 * disagrees with an exclusion needs the line to change and the file that holds it.
 *
 * A glob comes from a file in the repository, so it is text to escape and never markup.
 *
 * For every board, the list of excluded files holds every excluded file once and no other file, each
 * with the escaped glob that excluded it, or the marker when it has none, and that rule's source
 * (docs/adr/0045-ignore-and-tests-lists.md; issue #187; Decision by Kei-naga (GitHub Kei-naga),
 * 2026-12-26).
 *
 * The model reads the plan and escapes with its own table. The driver reads the list back strictly
 * and reports whatever it does not recognize, so broken markup and stray text are differences.
 *
 * Limits: facts-only boards of up to four files, in both languages; the styling is not checked.
 */

import { differs, type Observation, oracleProperty, pass, violation } from "@tanstack/oracles";
import fc from "fast-check";
import { buildBoard, renderBoardHtml } from "../../src/core/render/index.js";
import type { Facts } from "../../src/core/schemas/index.js";

const LAW = "board-shows-excluded-files";
const AUTHORITY =
  "docs/adr/0045-ignore-and-tests-lists.md; issue #187; Decision by Kei-naga (GitHub Kei-naga), 2026-12-26: an excluded file stays on the board with the rule that decided and where that rule lives";
const LIMITS =
  "Facts-only boards of up to four files, in Japanese and English; the styling is not checked.";

// ---------------------------------------------------------------------------------------------
// The grammar: a few files, each included or excluded by a rule from one source.
// ---------------------------------------------------------------------------------------------

type Source = "built-in" | "gitattributes" | "config";
type Language = "ja" | "en";

/** `null` is an included file. */
type FilePlan = { source: Source; pattern: string | null } | null;

interface Plan {
  files: Array<FilePlan>;
  language: Language;
}

const SOURCES: ReadonlyArray<Source> = ["built-in", "gitattributes", "config"];
const HOSTILE = `<img src=x>"&'/**`;
// "$&" is what String.replace reads as the whole match.
const PATTERNS = ["*.snap", "examples/**", HOSTILE, "</code></li></ul>", "$&"] as const;

const fileArb: fc.Arbitrary<FilePlan> = fc.oneof(
  { weight: 1, arbitrary: fc.constant(null) },
  {
    weight: 4,
    arbitrary: fc.record({
      source: fc.constantFrom(...SOURCES),
      pattern: fc.constantFrom(...PATTERNS),
    }),
  },
  {
    weight: 1,
    arbitrary: fc.record({
      source: fc.constantFrom<Source>("built-in"),
      pattern: fc.constantFrom(null),
    }),
  },
);
const planArb: fc.Arbitrary<Plan> = fc.record({
  files: fc.array(fileArb, { minLength: 1, maxLength: 4 }),
  language: fc.constantFrom<Language>("ja", "en"),
});

// ---------------------------------------------------------------------------------------------
// The model: the list the board shows.
// ---------------------------------------------------------------------------------------------

interface Row {
  path: string;
  source: string;
  label: string;
  /** The escaped glob, or `null` when a marker stands in for it. */
  glob: string | null;
  marker: string | null;
  lines: string;
}

interface Shown {
  count: string;
  rows: Array<Row>;
  unrecognized: string;
}

const LABELS: Record<Language, Record<Source | "marker", string>> = {
  ja: {
    "built-in": "組み込みの規則",
    gitattributes: ".gitattributes",
    config: ".behavvy.yml",
    marker: "生成コードの印",
  },
  en: {
    "built-in": "Built-in rule",
    gitattributes: ".gitattributes",
    config: ".behavvy.yml",
    marker: "generated-code marker",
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

const pathOf = (i: number): string => `f${i}.ts`;

function model({ files, language }: Plan): Shown {
  const labels = LABELS[language];
  const rows = files.flatMap(
    (file, i): Array<Row> =>
      file === null
        ? []
        : [
            {
              path: pathOf(i),
              source: file.source,
              label: labels[file.source],
              glob: file.pattern === null ? null : escaped(file.pattern),
              marker: file.pattern === null ? labels.marker : null,
              lines: `+${i + 1}/-${i}`,
            },
          ],
  );
  return { count: String(rows.length), rows, unrecognized: "" };
}

// ---------------------------------------------------------------------------------------------
// The driver: renders the board and reads its list of excluded files back.
// ---------------------------------------------------------------------------------------------

function toFacts({ files }: Plan): Facts {
  const excludedFiles = files.filter((file) => file !== null).length;
  return {
    schemaVersion: 3,
    change: {
      repo: "example/behavvy",
      pullRequest: { number: 187, title: "Exclude files", body: "" },
      baseSha: "1111111",
      headSha: "2222222",
    },
    files: files.map((file, i) => ({
      path: pathOf(i),
      status: "modified",
      additions: i + 1,
      deletions: i,
      changedLineRanges: [],
      ...(file === null
        ? { classification: "included" }
        : {
            classification: "noise",
            exclusion: {
              source: file.source,
              ...(file.pattern === null ? {} : { pattern: file.pattern }),
            },
          }),
    })),
    verificationFiles: [],
    risks: [],
    coverage: {
      unjudged: [],
      repository: { depth: "head-and-base", sourcesRead: 1, sourcesTotal: 1 },
    },
    stats: {
      totalFiles: files.length,
      includedFiles: files.length - excludedFiles,
      excludedFiles,
      totalAdditions: files.reduce((sum, _file, i) => sum + i + 1, 0),
      totalDeletions: files.reduce((sum, _file, i) => sum + i, 0),
      truncated: false,
    },
  };
}

const DRAWER =
  /<details class="excluded-drawer" id="excluded-files" data-source="fact">\s*<summary>[^<(]*\((\d+)\).*?<\/summary>\s*<ul class="excluded-list">(.*?)<\/ul>\s*<\/details>/s;
const NONE = /<p class="muted">[^<]*: (0)<\/p>/;
const ROW =
  /<li><code>([^<]*)<\/code> <span class="reason-pill" data-exclusion-source="([^"]*)">([^<:]*): (?:<code>([^<]*)<\/code>|([^<]+))<\/span> <span class="muted">\(([^<)]*)\)<\/span><\/li>/g;

function readShown(html: string): Shown {
  const drawer = DRAWER.exec(html);
  if (drawer === null) {
    return { count: NONE.exec(html)?.[1] ?? "no list", rows: [], unrecognized: "" };
  }
  const rows: Array<Row> = [];
  const unrecognized = (drawer[2] ?? "").replace(
    ROW,
    (_match, path: string, source: string, label: string, glob, marker, lines: string) => {
      rows.push({ path, source, label, glob: glob ?? null, marker: marker ?? null, lines });
      return "";
    },
  );
  return { count: drawer[1] ?? "no count", rows, unrecognized };
}

function drive(plan: Plan, observe: (checkpoint: string, value: unknown) => void): void {
  try {
    const board = buildBoard({
      facts: toFacts(plan),
      narrative: null,
      clock: { now: () => new Date("2026-12-26T00:00:00.000Z") },
      generation: { mode: "facts-only", generator: "oracle" },
    });
    observe("excluded", readShown(renderBoardHtml(board, { language: plan.language })));
  } catch (error) {
    observe("threw", error instanceof Error ? `${error.name}: ${error.message}` : String(error));
  }
}

function check(observations: ReadonlyArray<Observation>, expected: Shown) {
  const threw = observations.find((obs) => obs.checkpoint === "threw");
  if (threw !== undefined) {
    return violation("threw", `production threw: ${String(threw.value)}`, LAW, {
      actual: threw.value,
      expected: "no throw",
    });
  }
  const seen = observations.find((obs) => obs.checkpoint === "excluded")?.value ?? "no observation";
  return differs("excluded", LAW, seen, expected, "the list differed from the model") ?? pass;
}

// ---------------------------------------------------------------------------------------------
// Constructions.
// ---------------------------------------------------------------------------------------------

interface Construction {
  state: string;
  files: Array<FilePlan>;
  language?: Language;
  holds: (plan: Plan) => boolean;
}

const by = (source: Source, pattern: string | null): FilePlan => ({ source, pattern });
const isMarker = (file: FilePlan): boolean => file !== null && file.pattern === null;

const CASES: ReadonlyArray<Construction> = [
  ...SOURCES.flatMap((source) =>
    (["ja", "en"] as const).map((language) => ({
      state: `a glob from ${source} in ${language}`,
      files: [by(source, "examples/**")],
      language,
      holds: (plan: Plan) =>
        plan.language === language &&
        plan.files.some((file) => file?.source === source && file.pattern !== null),
    })),
  ),
  ...(["ja", "en"] as const).map((language) => ({
    state: `a marker in ${language}`,
    files: [by("built-in", null)],
    language,
    holds: (plan: Plan) => plan.language === language && plan.files.some(isMarker),
  })),
  {
    state: "a glob holding markup",
    files: [by("config", HOSTILE)],
    holds: (plan) => plan.files.some((file) => file?.pattern === HOSTILE),
  },
  {
    state: "two files excluded by different sources",
    files: [by("config", "examples/**"), by("gitattributes", "*.snap")],
    holds: (plan) =>
      new Set(plan.files.flatMap((file) => (file === null ? [] : [file.source]))).size > 1,
  },
  {
    state: "an included file beside an excluded one",
    files: [null, by("built-in", "*.snap")],
    holds: (plan) => plan.files.includes(null) && plan.files.some((file) => file !== null),
  },
  {
    state: "no excluded file",
    files: [null],
    holds: (plan) => plan.files.every((file) => file === null),
  },
];

const withRows = (shown: Shown, change: (row: Row, i: number) => Row): Shown => ({
  ...shown,
  rows: shown.rows.map(change),
});

oracleProperty({
  id: LAW,
  owns: ["src/core/render/exclusion.ts"],
  law: {
    statement:
      "For every board, the list of excluded files holds every excluded file once and no other file, each with the escaped glob that excluded it, or the generated-code marker when it has no glob, and the source of that rule.",
    authority: AUTHORITY,
    limits: LIMITS,
  },
  histories: {
    arbitrary: planArb,
    runs: 60,
    fixedSeeds: [187],
    states: CASES.map((c) => c.state),
    constructed: CASES.map(({ state, files, language }) => ({
      name: state,
      enters: [state],
      build: (base: Plan): Plan => ({ files, language: language ?? base.language }),
    })),
  },
  model,
  reached: (plan) => CASES.filter((c) => c.holds(plan)).map((c) => c.state),
  driver: drive,
  check: (_plan, observations, expected) => check(observations, expected),
  calibrations: [
    {
      name: "rejects a glob shown without escaping",
      law: LAW,
      history: { constructed: "a glob holding markup" },
      driver: (plan, observe) => {
        observe(
          "excluded",
          withRows(model(plan), (row) => ({ ...row, glob: HOSTILE })),
        );
      },
    },
    {
      name: "rejects a rule shown on another file's row",
      law: LAW,
      history: { constructed: "two files excluded by different sources" },
      driver: (plan, observe) => {
        const shown = model(plan);
        observe(
          "excluded",
          withRows(shown, (row, i) => ({
            ...(shown.rows[shown.rows.length - 1 - i] ?? row),
            path: row.path,
            lines: row.lines,
          })),
        );
      },
    },
    {
      name: "rejects a repository's rule shown as built in",
      law: LAW,
      history: { constructed: "a glob from config in en" },
      driver: (plan, observe) => {
        observe(
          "excluded",
          withRows(model(plan), (row) => ({
            ...row,
            source: "built-in",
            label: LABELS[plan.language]["built-in"],
          })),
        );
      },
    },
    {
      name: "rejects an excluded file missing from the board",
      law: LAW,
      history: { constructed: "an included file beside an excluded one" },
      driver: (_plan, observe) => {
        observe("excluded", { count: "0", rows: [], unrecognized: "" });
      },
    },
  ],
});
