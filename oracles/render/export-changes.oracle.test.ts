/**
 * This oracle owns how the board shows the export changes that the facts carry on a changed file,
 * checked on the file rows of the HTML that `renderBoardHtml(buildBoard(...))` returns. It owns
 * `src/core/render/export-changes.ts`.
 *
 * ```ts
 * renderBoardHtml(boardWhereFileRemovedAndAdded("src/f0.ts", ["old"], ["a<b"]))
 * // → the row of src/f0.ts lists, as facts, removed: <code>old</code> and added: <code>a&lt;b</code>
 * renderBoardHtml(boardWithoutExportChanges) // → no such list in any row
 * ```
 *
 * Why does a row with removed exports not count as a row with a risk? Almost every pull request
 * changes an export, so a risk mark for each one hides the files whose risk is worth reading. A
 * declared public API path raises a risk signal of its own, and that signal marks the row.
 *
 * A name comes from the pull request's source: an `export * from` line is named after its module
 * specifier, which can hold any character, so a name is text to escape and never markup. The three
 * groups are kept apart, since losing an export and gaining one ask different things of a reader.
 *
 * For every board, the row of each included file with `exportChanges` shows every removed, changed,
 * and added export name, escaped, as a fact; a row without them shows none, and they never mark the
 * file as having a risk (issue #84; Decision by Kei-naga (GitHub Kei-naga), 2026-12-22).
 *
 * The model reads the plan: each file's names by group and whether a risk signal cites it. It
 * escapes the names with its own table and never calls production's. The driver reads each row back
 * strictly, and reports whatever it does not recognize in the file cell or a list, so broken markup
 * and stray text are differences.
 *
 * Limits: facts-only boards of up to three included files, in both languages; the list's styling is
 * not checked.
 */

import { differs, type Observation, oracleProperty, pass, violation } from "@tanstack/oracles";
import fc from "fast-check";
import { buildBoard, renderBoardHtml } from "../../src/core/render/index.js";
import type { Facts } from "../../src/core/schemas/index.js";

const LAW = "board-shows-export-changes";
const AUTHORITY =
  "docs/adr/0027-export-changes-as-facts.md; issue #84; Decision by Kei-naga (GitHub Kei-naga), 2026-12-22: the board shows a changed file's removed, changed, and added export names on the file's row as a fact, and they are not a risk";
const LIMITS =
  "Facts-only boards of up to three included files, in Japanese and English; the list's styling is not checked.";

// ---------------------------------------------------------------------------------------------
// The grammar: a few included files, each with export names by group, some cited by a risk signal.
// ---------------------------------------------------------------------------------------------

type Group = "removed" | "changed" | "added";
type Names = Record<Group, Array<string>>;

interface FilePlan {
  names: Names | null;
  risk: boolean;
}

interface Plan {
  files: Array<FilePlan>;
  language: "ja" | "en";
}

const GROUPS: ReadonlyArray<Group> = ["removed", "changed", "added"];
const HOSTILE = `* from ./<img src=x>"&'.js`;
// "$&" is what String.replace reads as the whole match.
const NAMES = ["parse", "Zeta", HOSTILE, "</code></li></tr>", "$&"] as const;

const namesArb = fc.subarray([...NAMES], { maxLength: 3 });
const planArb: fc.Arbitrary<Plan> = fc.record({
  files: fc.array(
    fc.record({
      names: fc.option(fc.record({ removed: namesArb, changed: namesArb, added: namesArb })),
      risk: fc.boolean(),
    }),
    { minLength: 1, maxLength: 3 },
  ),
  language: fc.constantFrom("ja" as const, "en" as const),
});

// ---------------------------------------------------------------------------------------------
// The model: what each row shows.
// ---------------------------------------------------------------------------------------------

interface ShownGroup {
  group: string;
  label: string;
  names: Array<string>;
}

interface Row {
  path: string;
  markedRisk: boolean;
  riskPill: boolean;
  /** One entry per list in the row. */
  lists: Array<{ source: string; groups: Array<ShownGroup>; unrecognized: string }>;
  /** What the file cell holds besides the path, the risk pill, and the lists. */
  rest: string;
}

const LABELS: Record<Plan["language"], Record<Group, string>> = {
  ja: { removed: "削除した export", changed: "変わった export", added: "増えた export" },
  en: { removed: "Exports removed", changed: "Exports changed", added: "Exports added" },
};

const ENTITIES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};
const escaped = (text: string): string => [...text].map((ch) => ENTITIES[ch] ?? ch).join("");

const pathOf = (i: number): string => `src/f${i}.ts`;

function model(plan: Plan): Array<Row> {
  return plan.files.map(({ names, risk }, i) => {
    const groups = GROUPS.flatMap((group) => {
      const shown = names?.[group] ?? [];
      return shown.length === 0
        ? []
        : [{ group, label: LABELS[plan.language][group], names: shown.map(escaped) }];
    });
    return {
      path: pathOf(i),
      markedRisk: risk,
      riskPill: risk,
      lists: groups.length === 0 ? [] : [{ source: "fact", groups, unrecognized: "" }],
      rest: "",
    };
  });
}

// ---------------------------------------------------------------------------------------------
// The driver: renders the board and reads its file rows back.
// ---------------------------------------------------------------------------------------------

function toFacts(plan: Plan): Facts {
  return {
    schemaVersion: 3,
    change: {
      repo: "example/pr-storyboard",
      pullRequest: {
        number: 84,
        title: "Change exports",
        body: "",
      },
      baseSha: "1111111",
      headSha: "2222222",
    },
    files: plan.files.map(({ names }, i) => ({
      path: pathOf(i),
      status: "modified",
      additions: 1,
      deletions: 1,
      classification: "included",
      changedLineRanges: [],
      ...(names !== null ? { exportChanges: names } : {}),
    })),
    verificationFiles: [],
    risks: plan.files.flatMap(({ risk }, i) =>
      risk
        ? [
            {
              kind: "auth-permission" as const,
              severity: "medium" as const,
              title: `Signal on f${i}`,
              evidence: [{ path: pathOf(i) }],
              hardToReverse: false,
            },
          ]
        : [],
    ),
    coverage: {
      unjudged: [],
      repository: { depth: "head-and-base", sourcesRead: 1, sourcesTotal: 1 },
    },
    stats: {
      totalFiles: plan.files.length,
      includedFiles: plan.files.length,
      excludedFiles: 0,
      totalAdditions: plan.files.length,
      totalDeletions: plan.files.length,
      truncated: false,
    },
  };
}

function readList(attributes: string, body: string): Row["lists"][number] {
  const groups: Array<ShownGroup> = [];
  const unrecognized = body.replace(
    /<li data-export-change="([^"]*)"><span>([^<]*)<\/span>((?: <code>[^<]*<\/code>)+)<\/li>/g,
    (_match, group: string, label: string, codes: string) => {
      const names = [...codes.matchAll(/<code>([^<]*)<\/code>/g)].map((code) => code[1] ?? "");
      groups.push({ group, label, names });
      return "";
    },
  );
  const source = /^ data-source="([^"]*)"$/.exec(attributes)?.[1] ?? `unrecognized${attributes}`;
  return { source, groups, unrecognized };
}

const LIST = /<ul class="export-changes"([^>]*)>(.*?)<\/ul>/gs;

function readRows(html: string): Array<Row> {
  return [...html.matchAll(/<tr data-file-row ([^>]*)>(.*?)<\/tr>/gs)].map((match) => {
    const [, attributes = "", body = ""] = match;
    const path = /data-file-path="([^"]*)"/.exec(attributes)?.[1] ?? "no path";
    const cell = /<td>(.*?)<\/td>/s.exec(body)?.[1] ?? "no cell";
    return {
      path,
      markedRisk: attributes.includes('data-has-risk="true"'),
      riskPill: body.includes("mini-pill-risk"),
      lists: [...body.matchAll(LIST)].map((list) => readList(list[1] ?? "", list[2] ?? "")),
      rest: cell
        .replace(LIST, "")
        .replace(`<code>${path}</code>`, "")
        .replace(/<span class="mini-pill mini-pill-risk">[^<]*<\/span>/, "")
        .trim(),
    };
  });
}

function drive(plan: Plan, observe: (checkpoint: string, value: unknown) => void): void {
  try {
    const board = buildBoard({
      facts: toFacts(plan),
      narrative: null,
      clock: { now: () => new Date("2026-12-22T00:00:00.000Z") },
      generation: { mode: "facts-only", generator: "oracle" },
    });
    observe("rows", readRows(renderBoardHtml(board, { language: plan.language })));
  } catch (error) {
    observe("threw", error instanceof Error ? `${error.name}: ${error.message}` : String(error));
  }
}

function check(observations: ReadonlyArray<Observation>, expected: ReadonlyArray<Row>) {
  const threw = observations.find((obs) => obs.checkpoint === "threw");
  if (threw !== undefined) {
    return violation("threw", `production threw: ${String(threw.value)}`, LAW, {
      actual: threw.value,
      expected: "no throw",
    });
  }
  const seen = observations.find((obs) => obs.checkpoint === "rows")?.value ?? "no observation";
  return differs("rows", LAW, seen, expected, "the file rows differed from the model") ?? pass;
}

// ---------------------------------------------------------------------------------------------
// Constructions.
// ---------------------------------------------------------------------------------------------

const file = (names: Partial<Names> | null, risk = false): FilePlan => ({
  names: names && { removed: [], changed: [], added: [], ...names },
  risk,
});

interface Construction {
  state: string;
  files: Array<FilePlan>;
  language?: Plan["language"];
  holds: (plan: Plan) => boolean;
}

const count = (f: FilePlan, group: Group): number => f.names?.[group].length ?? 0;
const shows = (f: FilePlan): boolean => GROUPS.some((group) => count(f, group) > 0);

const CASES: ReadonlyArray<Construction> = [
  ...GROUPS.map((group) => ({
    state: `only ${group} exports`,
    files: [file({ [group]: ["parse"] })],
    holds: (plan: Plan) =>
      plan.files.some((f) => GROUPS.every((g) => count(f, g) > 0 === (g === group))),
  })),
  {
    state: "several names in every group",
    files: [file({ removed: ["Zeta", "parse"], changed: ["Zeta", "$&"], added: ["parse", "$&"] })],
    holds: (plan) => plan.files.some((f) => GROUPS.every((g) => count(f, g) > 1)),
  },
  {
    state: "a name holding markup",
    files: [file({ added: [HOSTILE] })],
    holds: (plan) =>
      plan.files.some((f) => GROUPS.some((g) => f.names?.[g].includes(HOSTILE) === true)),
  },
  {
    state: "export changes without a risk signal",
    files: [file({ removed: ["parse"] })],
    holds: (plan) => plan.files.some((f) => shows(f) && !f.risk),
  },
  {
    state: "export changes beside a risk signal",
    files: [file({ removed: ["parse"] }, true)],
    holds: (plan) => plan.files.some((f) => shows(f) && f.risk),
  },
  {
    state: "a file without export changes beside one with them",
    files: [file(null), file({ added: ["parse"] })],
    holds: (plan) => plan.files.some((f) => f.names === null) && plan.files.some(shows),
  },
  {
    state: "export changes with every group empty",
    files: [file({})],
    holds: (plan) => plan.files.some((f) => f.names !== null && !shows(f)),
  },
  ...(["ja", "en"] as const).map((language) => ({
    state: `labels in ${language}`,
    files: [file({ removed: ["parse"], changed: ["Zeta"], added: ["$&"] })],
    language,
    holds: (plan: Plan) => plan.language === language && plan.files.some(shows),
  })),
];

oracleProperty({
  id: LAW,
  owns: ["src/core/render/export-changes.ts"],
  law: {
    statement:
      "For every board, the row of each included file with exportChanges shows every removed, changed, and added export name, escaped, as a fact; a row without them shows none, and they never mark the file as having a risk.",
    authority: AUTHORITY,
    limits: LIMITS,
  },
  histories: {
    arbitrary: planArb,
    runs: 60,
    fixedSeeds: [84],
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
      name: "rejects a risk mark for an export change",
      law: LAW,
      history: { constructed: "export changes without a risk signal" },
      driver: (plan, observe) => {
        observe(
          "rows",
          model(plan).map((row) => ({ ...row, markedRisk: true, riskPill: true })),
        );
      },
    },
    {
      name: "rejects a name shown without escaping",
      law: LAW,
      history: { constructed: "a name holding markup" },
      driver: (plan, observe) => {
        observe(
          "rows",
          model(plan).map((row) => ({
            ...row,
            lists: row.lists.map((list) => ({
              ...list,
              groups: list.groups.map((shown) => ({ ...shown, names: [HOSTILE] })),
            })),
          })),
        );
      },
    },
    {
      name: "rejects a file's names shown on another row",
      law: LAW,
      history: { constructed: "a file without export changes beside one with them" },
      driver: (plan, observe) => {
        const rows = model(plan);
        observe(
          "rows",
          rows.map((row, i) => ({ ...row, lists: rows[rows.length - 1 - i]?.lists ?? [] })),
        );
      },
    },
  ],
});
