/**
 * This oracle owns the export changes that the facts carry on each changed file, checked on
 * `facts.files[].exportChanges` from `analyzePrDeep`. It owns `src/core/analyze/public-api.ts`,
 * where the diff is made.
 *
 * ```ts
 * analyzePrDeep(prRemovingAndAddingExportsOf("src/f0.ts"))
 * // → facts.files[0].exportChanges: { removed: ["Alpha", "alpha"], changed: [], added: ["_mid"] }
 * analyzePrDeep(prChangingOnlyAFunctionBody) // → no exportChanges on the file
 * ```
 *
 * Why is an export change not a risk signal? Almost every pull request that touches code changes an
 * export, so a signal for each one buries the signals worth reading. It is still worth knowing next
 * to the file it happened in, so it is a fact about the file. Only a declared public API path makes
 * it a contract change, and that signal is code-risks.oracle.test.ts's promise.
 *
 * A file's role (a test, a doc by its extension, or a noise file carries nothing) and its exports at base and head
 * decide what it carries. The configured public API paths decide a risk, so the same pull request
 * carries the same export changes whatever they are.
 *
 * For every PR, each included changed file in `facts.files` that is neither a test nor a doc carries
 * `exportChanges` with its sorted removed, changed, and added export names iff its exports changed;
 * every other file carries none (issue #84; Decision by Kei-naga (GitHub Kei-naga), 2026-12-22).
 *
 * The model reads the plan: each file's role and status, and what happened to each of its exports. It
 * never reads the rendered source. Every rendered file also changes something that is not an export,
 * so a file without an export change still has a diff. The names sort differently by UTF-16 and by
 * locale, and are rendered in reverse order.
 *
 * Limits: TypeScript functions only, in Markdown files too, since what counts as an export change in each language is
 * code-risks.oracle.test.ts's promise; one path per role; up to four files per PR; UTF-16 order.
 */

import { differs, type Observation, oracleProperty, pass, violation } from "@tanstack/oracles";
import fc from "fast-check";
import {
  analyzePrDeep,
  createTreeSitterCodeParser,
  DEFAULT_STORYBOARD_CONFIG,
  type FileContentPair,
} from "../../src/core/analyze/index.js";
import { FactsSchema, type PrData } from "../../src/core/schemas/index.js";

const LAW = "export-changes-on-changed-file";
const AUTHORITY =
  "docs/adr/0027-export-changes-as-facts.md; issue #84; Decision by Kei-naga (GitHub Kei-naga), 2026-12-22: an export change is a fact on the changed file, not a risk signal: each included file that is neither a test nor a doc carries its sorted removed, changed, and added export names iff its exports changed, whatever the public API paths are; issue #168; Decision by Kei-naga (GitHub Kei-naga), 2026-12-26: an extension (.md, .mdx, .rst, .adoc) alone makes a file a doc, so a docs/ directory decides no role";
const LIMITS =
  "TypeScript functions only, in Markdown files too; one path per role; up to four files per PR; what counts as an export change in each language is public-api-change-detection-and-severity's promise.";

// ---------------------------------------------------------------------------------------------
// The grammar: a few files, each with a role, a status, and what happened to each export name.
// ---------------------------------------------------------------------------------------------

type Role = "code" | "test" | "doc" | "noise";
type Status = "added" | "modified" | "deleted" | "renamed";
type Fate = "absent" | "kept" | "removed" | "changed" | "added";
type Surface = "unset" | "empty" | "every file";

// In UTF-16 order, which no locale order matches.
const NAMES = ["Alpha", "Zeta", "_mid", "alpha"] as const;

interface FilePlan {
  role: Role;
  status: Status;
  fates: Array<Fate>;
}

interface Plan {
  files: Array<FilePlan>;
  source: "snapshot" | "patch";
  surface: Surface;
}

const ROLES: ReadonlyArray<Role> = ["code", "test", "doc", "noise"];
const STATUSES: ReadonlyArray<Status> = ["added", "modified", "deleted", "renamed"];
const FATES: ReadonlyArray<Fate> = ["absent", "kept", "removed", "changed", "added"];
const SURFACES: ReadonlyArray<Surface> = ["unset", "empty", "every file"];

const planArb: fc.Arbitrary<Plan> = fc.record({
  files: fc.array(
    fc.record({
      role: fc.oneof(
        { arbitrary: fc.constant<Role>("code"), weight: 3 },
        { arbitrary: fc.constantFrom(...ROLES), weight: 1 },
      ),
      status: fc.constantFrom(...STATUSES),
      fates: fc.array(fc.constantFrom(...FATES), {
        minLength: NAMES.length,
        maxLength: NAMES.length,
      }),
    }),
    { minLength: 1, maxLength: 4 },
  ),
  source: fc.constantFrom<Plan["source"]>("snapshot", "patch"),
  surface: fc.constantFrom(...SURFACES),
});

const PATHS: Record<Role, (i: number) => string> = {
  code: (i) => `src/f${i}.ts`,
  test: (i) => `src/f${i}.test.ts`,
  doc: (i) => `src/f${i}.md`,
  noise: (i) => `src/f${i}.mock.ts`,
};

// An added file has no base to lose or keep an export from, and a deleted file no head.
function fateOf(file: FilePlan, n: number): Fate {
  const fate = file.fates[n] as Fate;
  if (fate === "absent") return fate;
  if (file.status === "added") return "added";
  return file.status === "deleted" ? "removed" : fate;
}

// ---------------------------------------------------------------------------------------------
// The model: what each file carries, from its role and its exports' fates.
// ---------------------------------------------------------------------------------------------

interface Changes {
  removed: Array<string>;
  changed: Array<string>;
  added: Array<string>;
}

type Carried = Array<{ path: string; exportChanges: Changes | null }>;

function changesOf(file: FilePlan): Changes {
  const withFate = (fate: Fate) => NAMES.filter((_, n) => fateOf(file, n) === fate);
  return { removed: withFate("removed"), changed: withFate("changed"), added: withFate("added") };
}

const isEmpty = ({ removed, changed, added }: Changes): boolean =>
  removed.length + changed.length + added.length === 0;

function model(plan: Plan): Carried {
  return plan.files.map((file, i) => {
    const changes = changesOf(file);
    return {
      path: PATHS[file.role](i),
      exportChanges: file.role === "code" && !isEmpty(changes) ? changes : null,
    };
  });
}

// ---------------------------------------------------------------------------------------------
// The driver: the PR and a snapshot of every file it changes.
// ---------------------------------------------------------------------------------------------

const parser = await createTreeSitterCodeParser();

// Each side's lines, in the reverse of the order the facts list them in.
function linesOn(file: FilePlan, side: "base" | "head"): Array<string> {
  if (file.status === (side === "base" ? "added" : "deleted")) return [];
  const exported = NAMES.flatMap((name, n) => {
    const fate = fateOf(file, n);
    if (fate === "absent" || fate === (side === "base" ? "added" : "removed")) return [];
    const type = fate === "changed" && side === "head" ? "number" : "string";
    return [`export function ${name}(x: ${type}): void {}`];
  });
  return [`const internal = "${side}";`, ...exported.reverse()];
}

function toPatch(base: ReadonlyArray<string>, head: ReadonlyArray<string>): string {
  return [
    `@@ -${base.length === 0 ? 0 : 1},${base.length} +${head.length === 0 ? 0 : 1},${head.length} @@`,
    ...base.map((line) => `${head.includes(line) ? " " : "-"}${line}`),
    ...head.filter((line) => !base.includes(line)).map((line) => `+${line}`),
  ].join("\n");
}

async function carriedBy(plan: Plan): Promise<Carried> {
  const files: PrData["files"] = [];
  const changedFilePairs: Array<FileContentPair> = [];
  plan.files.forEach((file, i) => {
    const base = linesOn(file, "base");
    const head = linesOn(file, "head");
    const change = {
      path: PATHS[file.role](i),
      status: file.status,
      ...(file.status === "renamed" ? { previousPath: `src/old${i}.ts` } : {}),
      patch: toPatch(base, head),
    };
    files.push({
      ...change,
      additions: head.filter((line) => !base.includes(line)).length,
      deletions: base.filter((line) => !head.includes(line)).length,
    });
    // The git loader leaves noise files out, but a snapshot handed in by a caller may hold them.
    changedFilePairs.push({
      ...change,
      baseContent: base.join("\n"),
      headContent: head.join("\n"),
    });
  });
  const pr: PrData = {
    schemaVersion: 3,
    repo: "example/pr-storyboard",
    pullRequest: {
      number: 84,
      title: "Change exports",
      body: "",
    },
    baseSha: "1111111",
    headSha: "2222222",
    commits: [{ sha: "2222222", message: "Change exports" }],
    files,
  };
  const publicApiPaths = { unset: undefined, empty: [], "every file": ["**"] }[plan.surface];
  const facts = await analyzePrDeep(pr, {
    parser,
    config: {
      ...DEFAULT_STORYBOARD_CONFIG,
      risk: {
        ...DEFAULT_STORYBOARD_CONFIG.risk,
        ...(publicApiPaths !== undefined ? { publicApiPaths } : {}),
      },
    },
    ...(plan.source === "snapshot"
      ? { repoSnapshot: { trackedFiles: [], repoFiles: [], changedFilePairs } }
      : {}),
  });
  return FactsSchema.parse(facts).files.map((file) => ({
    path: file.path,
    exportChanges: file.exportChanges ?? null,
  }));
}

async function drive(
  plan: Plan,
  observe: (checkpoint: string, value: unknown) => void,
): Promise<void> {
  try {
    observe("files", await carriedBy(plan));
  } catch (error) {
    observe("threw", error instanceof Error ? `${error.name}: ${error.message}` : String(error));
  }
}

function check(observations: ReadonlyArray<Observation>, expected: Carried) {
  const threw = observations.find((obs) => obs.checkpoint === "threw");
  if (threw !== undefined) {
    return violation("threw", `production threw: ${String(threw.value)}`, LAW, {
      actual: threw.value,
      expected: "no throw",
    });
  }
  const seen = observations.find((obs) => obs.checkpoint === "files")?.value ?? "no observation";
  return (
    differs("files", LAW, seen, expected, "the files' export changes differed from the model") ??
    pass
  );
}

// ---------------------------------------------------------------------------------------------
// Constructions.
// ---------------------------------------------------------------------------------------------

const file = (role: Role, status: Status, ...fates: Array<Fate>): FilePlan => ({
  role,
  status,
  fates: NAMES.map((_, n) => fates[n] ?? "absent"),
});

const planOf = (
  files: Array<FilePlan>,
  source: Plan["source"] = "snapshot",
  surface: Surface = "unset",
): Plan => ({ files, source, surface });

interface Construction {
  state: string;
  plan: Plan;
  holds: (plan: Plan) => boolean;
}

const carriers = (plan: Plan): Array<FilePlan> =>
  plan.files.filter((_, i) => model(plan)[i]?.exportChanges !== null);

const someCarrier =
  (test: (file: FilePlan) => boolean) =>
  (plan: Plan): boolean =>
    carriers(plan).some(test);

const CASES: ReadonlyArray<Construction> = [
  {
    state: "names sorted in each group",
    plan: planOf([file("code", "modified", "removed", "added", "added", "removed")]),
    holds: someCarrier((f) => Object.values(changesOf(f)).some((names) => names.length > 1)),
  },
  {
    state: "all three groups in one file",
    plan: planOf([file("code", "modified", "removed", "changed", "added", "kept")]),
    holds: someCarrier((f) => Object.values(changesOf(f)).every((names) => names.length > 0)),
  },
  ...STATUSES.map((status) => ({
    state: `export changed in a file that is ${status}`,
    plan: planOf([file("code", status, status === "modified" ? "changed" : "added")]),
    holds: someCarrier((f) => f.status === status),
  })),
  ...(["snapshot", "patch"] as const).map((source) => ({
    state: `export removed, seen by ${source}`,
    plan: planOf([file("code", "modified", "removed", "kept")], source),
    holds: (plan: Plan) =>
      plan.source === source && someCarrier((f) => changesOf(f).removed.length > 0)(plan),
  })),
  ...SURFACES.map((surface) => ({
    state: `public API paths ${surface}`,
    plan: planOf([file("code", "modified", "added", "kept")], "snapshot", surface),
    holds: (plan: Plan) => plan.surface === surface && carriers(plan).length > 0,
  })),
  {
    state: "two files carry their own changes",
    plan: planOf([file("code", "modified", "added"), file("code", "modified", "kept", "removed")]),
    holds: (plan) => new Set(carriers(plan).map((f) => JSON.stringify(changesOf(f)))).size > 1,
  },
  {
    state: "exports kept while the file changes",
    plan: planOf([file("code", "modified", "kept", "kept")]),
    holds: (plan) =>
      plan.files.some((f) => f.role === "code" && f.status === "modified" && isEmpty(changesOf(f))),
  },
  {
    state: "renamed onto a public API path with its exports kept",
    plan: planOf([file("code", "renamed", "kept")], "snapshot", "every file"),
    holds: (plan) =>
      plan.surface === "every file" &&
      plan.files.some((f) => f.role === "code" && f.status === "renamed" && isEmpty(changesOf(f))),
  },
  // The role alone keeps the export change off the file.
  ...(["test", "doc", "noise"] as const).map((role) => ({
    state: `export change in a ${role} file left out`,
    plan: planOf([file(role, "modified", "removed", "added"), file("code", "modified", "added")]),
    holds: (plan: Plan) => plan.files.some((f) => f.role === role && !isEmpty(changesOf(f))),
  })),
];

oracleProperty({
  id: LAW,
  owns: ["src/core/analyze/public-api.ts"],
  law: {
    statement:
      "For every PR, each included changed file in facts.files that is neither a test nor a doc carries exportChanges with its sorted removed, changed, and added export names iff its exports changed; every other file carries none, and public API paths do not affect it.",
    authority: AUTHORITY,
    limits: LIMITS,
  },
  histories: {
    arbitrary: planArb,
    runs: 100,
    fixedSeeds: [84],
    states: CASES.map((c) => c.state),
    constructed: CASES.map(({ state, plan }) => ({
      name: state,
      enters: [state],
      build: (_base: Plan): Plan => plan,
    })),
  },
  model,
  reached: (plan) => CASES.filter((c) => c.holds(plan)).map((c) => c.state),
  driver: drive,
  check: (_plan, observations, expected) => check(observations, expected),
  calibrations: [
    {
      name: "rejects names in source order",
      law: LAW,
      history: { constructed: "names sorted in each group" },
      driver: (plan, observe) => {
        observe(
          "files",
          model(plan).map(({ path, exportChanges }) => ({
            path,
            exportChanges: exportChanges && {
              ...exportChanges,
              removed: [...exportChanges.removed].reverse(),
            },
          })),
        );
      },
    },
    {
      name: "rejects an export change on a test file",
      law: LAW,
      history: { constructed: "export change in a test file left out" },
      driver: (plan, observe) => {
        observe(
          "files",
          model(plan).map(({ path }, i) => ({
            path,
            exportChanges: changesOf(plan.files[i] as FilePlan),
          })),
        );
      },
    },
    {
      name: "rejects empty lists on a file whose exports are kept",
      law: LAW,
      history: { constructed: "exports kept while the file changes" },
      driver: (plan, observe) => {
        observe(
          "files",
          model(plan).map(({ path }) => ({
            path,
            exportChanges: { removed: [], changed: [], added: [] },
          })),
        );
      },
    },
  ],
});
