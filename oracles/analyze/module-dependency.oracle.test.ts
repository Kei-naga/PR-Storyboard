/**
 * This oracle owns the promise that `Facts.risks` shows where a PR makes one module depend on
 * another for the first time, checked on the module-dependency-new signals that
 * `analyzePrDeep(pr, { repoSnapshot })` returns. It owns `detectNewModuleDependencies` in
 * `src/core/analyze/dependency-graph.ts` and `detectSnapshotRisks`, which calls it.
 *
 * ```ts
 * analyzePrDeep(pr("src/a/m0.ts", '+import { v } from "../b/m0";'), { repoSnapshot })
 * // → module-dependency-new (medium) "src/a -> src/b", citing src/a/m0.ts
 * analyzePrDeep(pr("src/a/m0.test.ts", '+import { v } from "../b/m0";'), { repoSnapshot })
 * // → nothing: a test is not part of the module's architecture
 * analyzePrDeep(pr("src/a/m0.ts", '+import { v } from "../b/m0";'))
 * // → nothing: without the repository, the base is unknown
 * ```
 *
 * Why does adding `import { v } from "../b/m0"` to `src/a/m0.ts` raise nothing when
 * `src/a/m1.ts` already imports `../b/m1`? The signal is about directories, not files: `src/a`
 * already depended on `src/b`, so no boundary moved. And why does the same import raise a signal
 * when only `src/a/m0.test.ts` imported `src/b` before? Tests and docs do not count on either
 * side, so the dependency is new for the module's own code.
 *
 * Two sides decide each signal. The base is the repository before the PR: unchanged files as they
 * are at head, changed files with their base content at their base path (a renamed file at its
 * previous path), and no added file. The head is the repository snapshot. On each side, a
 * directory depends on another when a file in it that is neither a test (`*.test.*`) nor a doc
 * (under `docs/`) imports a file that exists on that side in the other directory.
 *
 * For every full repository snapshot, module-dependency-new (medium) fires once per directory
 * pair (from, to) such that some file that is neither a test nor a doc in `from` imports a file in
 * `to` at head and no such file in `from` did at base, citing those files. The rule rests on
 * docs/adr/0002-board-checks-behavior-against-purpose.md and the decision in the law's authority.
 * A break shows up as a new dependency the board does not show, or as one it shows although the
 * module already had it.
 *
 * The model reads each history's construction: twelve path slots over three source directories
 * and a docs directory, each slot's status, its previous directory when renamed, and the slots it
 * imports on each side. It decides which imports resolve by whether the target slot exists at that
 * path on that side; it never parses the rendered code. The driver renders the files as TypeScript
 * with relative imports, builds a snapshot the way the git loader does (an added file's base and a
 * deleted file's head are empty), runs `analyzePrDeep` with and without it, and records the
 * module-dependency-new signals of both runs.
 *
 * Limits: TypeScript files with relative imports only (resolution across languages is owned by
 * dependency-graph.oracle.test.ts); the snapshot holds every file of the repository; a snapshot
 * that lacks the base content of a changed file, and a run without a snapshot, raise nothing.
 */

import { posix } from "node:path";
import { differs, type Observation, oracleProperty, pass, violation } from "@tanstack/oracles";
import fc from "fast-check";
import {
  analyzePrDeep,
  type CodeParser,
  createTreeSitterCodeParser,
  type FileContentPair,
} from "../../src/core/analyze/index.js";
import type { FactRiskSignal, PrData } from "../../src/core/schemas/index.js";

const LAW = "module-dependency-new-on-new-edge";
const AUTHORITY =
  "docs/adr/0002-board-checks-behavior-against-purpose.md (architecture boundaries are a specification and constraint change); issue #47; Decision by Kei-naga (GitHub Kei-naga), 2026-12-18: module-dependency-new (medium) fires for each new directory pair whose importer is neither a test nor a doc, only with a full repository snapshot";
const LIMITS =
  "TypeScript files with relative imports only; the snapshot holds every repository file; three source directories, a docs directory and three names per directory; a missing base content or a run without a snapshot raises nothing.";

const DIRS = ["src/a", "src/b", "src/c", "docs/d"] as const;
const NAMES = ["m0", "m1", "m0.test"] as const;
const SLOTS = DIRS.length * NAMES.length;

// ---------------------------------------------------------------------------------------------
// The grammar: every slot has a status and the slots it imports on each side.
// ---------------------------------------------------------------------------------------------

type Status = "absent" | "unchanged" | "modified" | "added" | "deleted" | "renamed";

interface SlotPlan {
  status: Status;
  prevDir: number;
  baseImports: Array<number>;
  headImports: Array<number>;
}

interface Plan {
  slots: Array<SlotPlan>;
  baseKnown: boolean;
}

const importsArb = fc.array(fc.nat({ max: SLOTS - 1 }), { maxLength: 3 });

const slotArb: fc.Arbitrary<SlotPlan> = fc.record({
  status: fc.constantFrom<Status>("absent", "unchanged", "modified", "added", "deleted", "renamed"),
  prevDir: fc.nat({ max: DIRS.length - 1 }),
  baseImports: importsArb,
  headImports: importsArb,
});

const planArb: fc.Arbitrary<Plan> = fc.record({
  slots: fc.array(slotArb, { minLength: SLOTS, maxLength: SLOTS }),
  baseKnown: fc.boolean(),
});

// ---------------------------------------------------------------------------------------------
// Sides: where each slot lives and what it imports, before and after the PR.
// ---------------------------------------------------------------------------------------------

type Side = "base" | "head";

const headPath = (i: number): string =>
  `${DIRS[Math.floor(i / NAMES.length)]}/${NAMES[i % NAMES.length]}.ts`;

// A renamed file lived under a name no other slot uses, so the two sides never collide.
function pathOn(plan: Plan, i: number, side: Side): string {
  const slot = plan.slots[i] as SlotPlan;
  return side === "base" && slot.status === "renamed"
    ? `${DIRS[slot.prevDir]}/old${i}.ts`
    : headPath(i);
}

const ON_SIDE: Record<Side, ReadonlySet<Status>> = {
  base: new Set(["unchanged", "modified", "deleted", "renamed"]),
  head: new Set(["unchanged", "modified", "added", "renamed"]),
};

const exists = (plan: Plan, i: number, side: Side): boolean =>
  ON_SIDE[side].has((plan.slots[i] as SlotPlan).status);

// An unchanged file holds the same imports on both sides.
function importsOn(plan: Plan, i: number, side: Side): Array<number> {
  const slot = plan.slots[i] as SlotPlan;
  return side === "base" && slot.status !== "unchanged" ? slot.baseImports : slot.headImports;
}

// An import names the target's head path, so it resolves only where the target lives there.
const resolves = (plan: Plan, j: number, side: Side): boolean =>
  exists(plan, j, side) && pathOn(plan, j, side) === headPath(j);

function contentOn(plan: Plan, i: number, side: Side): string {
  const from = posix.dirname(pathOn(plan, i, side));
  const lines = importsOn(plan, i, side).map((j) => {
    const spec = posix.relative(from, headPath(j).slice(0, -".ts".length));
    return `import { v } from "${spec.startsWith(".") ? spec : `./${spec}`}";`;
  });
  return [...lines, `export const v${i} = 1;`].join("\n");
}

// ---------------------------------------------------------------------------------------------
// The model: directory pairs on each side, from the construction alone.
// ---------------------------------------------------------------------------------------------

interface ExpectedSignal {
  kind: string;
  severity: string;
  title: string;
  evidence: Array<string>;
}

const compareUtf16 = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

// Rule: tests (`*.test.*`) and docs (under `docs/`) do not count as importers.
const counts = (path: string): boolean => !path.startsWith("docs/") && !path.includes(".test.");

function pairsOn(plan: Plan, side: Side): Map<string, Set<string>> {
  const pairs = new Map<string, Set<string>>();
  for (let i = 0; i < SLOTS; i += 1) {
    const path = pathOn(plan, i, side);
    if (!exists(plan, i, side) || !counts(path)) continue;
    for (const j of importsOn(plan, i, side)) {
      if (!resolves(plan, j, side)) continue;
      const from = posix.dirname(path);
      const to = posix.dirname(headPath(j));
      if (from === to) continue;
      const key = `${from} -> ${to}`;
      pairs.set(key, (pairs.get(key) ?? new Set()).add(path));
    }
  }
  return pairs;
}

const CHANGED: ReadonlySet<Status> = new Set(["modified", "added", "deleted", "renamed"]);

// The base is unknown when a changed file that existed before has no base content.
const baseUnknown = (plan: Plan): boolean =>
  !plan.baseKnown && plan.slots.some((slot) => CHANGED.has(slot.status) && slot.status !== "added");

function model(plan: Plan): Array<ExpectedSignal> {
  if (baseUnknown(plan)) return [];
  const base = pairsOn(plan, "base");
  return [...pairsOn(plan, "head")]
    .filter(([key]) => !base.has(key))
    .map(([key, importers]) => ({
      kind: "module-dependency-new",
      severity: "medium",
      title: `New module dependency: ${key}`,
      evidence: [...importers].sort(compareUtf16),
    }))
    .sort((a, b) => compareUtf16(a.title, b.title));
}

// ---------------------------------------------------------------------------------------------
// The driver: a snapshot built the way the git loader builds it.
// ---------------------------------------------------------------------------------------------

const parser: CodeParser = await createTreeSitterCodeParser();

function toInputs(plan: Plan): {
  pr: PrData;
  repoSnapshot: {
    repoFiles: Array<{ path: string; content: string }>;
    changedFilePairs: Array<FileContentPair>;
  };
} {
  const repoFiles: Array<{ path: string; content: string }> = [];
  const changedFilePairs: Array<FileContentPair> = [];
  const files: PrData["files"] = [];
  plan.slots.forEach((slot, i) => {
    if (exists(plan, i, "head"))
      repoFiles.push({ path: headPath(i), content: contentOn(plan, i, "head") });
    if (!CHANGED.has(slot.status)) return;
    const status = slot.status as FileContentPair["status"];
    const base = exists(plan, i, "base") ? contentOn(plan, i, "base") : "";
    const head = exists(plan, i, "head") ? contentOn(plan, i, "head") : "";
    const removed = base === "" ? [] : base.split("\n");
    const added = head === "" ? [] : head.split("\n");
    const patch = [
      `@@ -${removed.length === 0 ? 0 : 1},${removed.length} +${added.length === 0 ? 0 : 1},${added.length} @@`,
      ...removed.map((line) => `-${line}`),
      ...added.map((line) => `+${line}`),
    ].join("\n");
    const previousPath = slot.status === "renamed" ? pathOn(plan, i, "base") : undefined;
    files.push({
      path: headPath(i),
      status,
      ...(previousPath !== undefined ? { previousPath } : {}),
      additions: added.length,
      deletions: removed.length,
      patch,
    });
    changedFilePairs.push({
      path: headPath(i),
      status,
      ...(previousPath !== undefined ? { previousPath } : {}),
      ...(plan.baseKnown || slot.status === "added" ? { baseContent: base } : {}),
      headContent: head,
      patch,
    });
  });
  return {
    pr: {
      schemaVersion: 2,
      repo: "example/pr-storyboard",
      number: 47,
      title: "Move modules",
      body: "",
      baseSha: "1111111",
      headSha: "2222222",
      commits: [{ sha: "2222222", message: "Move modules" }],
      files,
    },
    repoSnapshot: { repoFiles, changedFilePairs },
  };
}

const toObserved = (risks: ReadonlyArray<FactRiskSignal>): Array<ExpectedSignal> =>
  risks
    .filter((risk) => String(risk.kind) === "module-dependency-new")
    .map((risk) => ({
      kind: String(risk.kind),
      severity: String(risk.severity),
      title: String(risk.title),
      evidence: risk.evidence.map((ref) => String(ref.path)),
    }));

async function drive(
  plan: Plan,
  observe: (checkpoint: string, value: unknown) => void,
): Promise<void> {
  const { pr, repoSnapshot } = toInputs(plan);
  try {
    observe("full", toObserved((await analyzePrDeep(pr, { parser, repoSnapshot })).risks));
    observe("patch", toObserved((await analyzePrDeep(pr, { parser })).risks));
  } catch (error) {
    observe("threw", error instanceof Error ? `${error.name}: ${error.message}` : String(error));
  }
}

function check(observations: ReadonlyArray<Observation>, expected: Array<ExpectedSignal>) {
  const threw = observations.find((obs) => obs.checkpoint === "threw");
  if (threw !== undefined) {
    return violation("threw", `production threw: ${String(threw.value)}`, LAW, {
      actual: threw.value,
      expected: "no throw",
    });
  }
  const seen = (checkpoint: string) =>
    observations.find((obs) => obs.checkpoint === checkpoint)?.value ?? "no observation";
  return (
    differs(
      "risks",
      LAW,
      { full: seen("full"), patch: seen("patch") },
      { full: expected, patch: [] },
      "module-dependency-new signals differed from the model",
    ) ?? pass
  );
}

// ---------------------------------------------------------------------------------------------
// Constructions: each starts from an empty repository and sets a few slots.
// ---------------------------------------------------------------------------------------------

const A0 = 0;
const A1 = 1;
const A0_TEST = 2;
const B0 = 3;
const B1 = 4;
const B0_TEST = 5;
const C0 = 6;
const D0 = 9;

const empty = (): SlotPlan => ({ status: "absent", prevDir: 0, baseImports: [], headImports: [] });

function repo(set: Record<number, Partial<SlotPlan> & { status: Status }>, baseKnown = true): Plan {
  return {
    slots: Array.from({ length: SLOTS }, (_, i) => ({ ...empty(), ...(set[i] ?? {}) })),
    baseKnown,
  };
}

interface Construction {
  state: string;
  plan: Plan;
  holds: (plan: Plan) => boolean;
}

const fires = (plan: Plan): boolean => model(plan).length > 0;
const silent = (plan: Plan): boolean =>
  !fires(plan) && plan.slots.some((s) => CHANGED.has(s.status));

const CASES: ReadonlyArray<Construction> = [
  {
    state: "new import in a modified file fires",
    plan: repo({ [A0]: { status: "modified", headImports: [B0] }, [B0]: { status: "unchanged" } }),
    holds: fires,
  },
  {
    state: "new file importing another module fires",
    plan: repo({ [A0]: { status: "added", headImports: [B0] }, [B0]: { status: "unchanged" } }),
    holds: fires,
  },
  {
    // Every changed file is new, so the patches alone would show the whole base: still nothing.
    state: "two new modules fire only with a snapshot",
    plan: repo({ [A0]: { status: "added", headImports: [B0] }, [B0]: { status: "added" } }),
    holds: (plan) =>
      fires(plan) && plan.slots.every((s) => s.status === "absent" || s.status === "added"),
  },
  {
    state: "two new targets fire apart",
    plan: repo({
      [A0]: { status: "modified", headImports: [B0, C0] },
      [B0]: { status: "unchanged" },
      [C0]: { status: "unchanged" },
    }),
    holds: (plan) => model(plan).length >= 2,
  },
  {
    state: "two importers cited together",
    plan: repo({
      [A0]: { status: "modified", headImports: [B0] },
      [A1]: { status: "added", headImports: [B1] },
      [B0]: { status: "unchanged" },
      [B1]: { status: "unchanged" },
    }),
    holds: (plan) => model(plan).some((s) => s.evidence.length >= 2),
  },
  {
    state: "import of a test target fires",
    plan: repo({
      [A0]: { status: "modified", headImports: [B0_TEST] },
      [B0_TEST]: { status: "unchanged" },
    }),
    holds: fires,
  },
  {
    state: "target that appears fires",
    plan: repo({ [A0]: { status: "unchanged", headImports: [B0] }, [B0]: { status: "added" } }),
    holds: fires,
  },
  {
    state: "renamed into another module fires",
    plan: repo({
      [A0]: { status: "renamed", prevDir: 2, baseImports: [B0], headImports: [B0] },
      [B0]: { status: "unchanged" },
    }),
    holds: fires,
  },
  {
    state: "edge held only by a test before fires",
    plan: repo({
      [A0]: { status: "modified", headImports: [B0] },
      [A0_TEST]: { status: "unchanged", headImports: [B0] },
      [B0]: { status: "unchanged" },
    }),
    holds: fires,
  },
  {
    state: "existing dependency silent",
    plan: repo({
      [A0]: { status: "modified", baseImports: [B0], headImports: [B0, B1] },
      [B0]: { status: "unchanged" },
      [B1]: { status: "unchanged" },
    }),
    holds: silent,
  },
  {
    state: "dependency held by another file silent",
    plan: repo({
      [A0]: { status: "modified", headImports: [B0] },
      [A1]: { status: "unchanged", headImports: [B1] },
      [B0]: { status: "unchanged" },
      [B1]: { status: "unchanged" },
    }),
    holds: silent,
  },
  {
    state: "test importer silent",
    plan: repo({
      [A0_TEST]: { status: "modified", headImports: [B0] },
      [B0]: { status: "unchanged" },
    }),
    holds: silent,
  },
  {
    state: "doc importer silent",
    plan: repo({ [D0]: { status: "modified", headImports: [A0] }, [A0]: { status: "unchanged" } }),
    holds: silent,
  },
  {
    state: "same module silent",
    plan: repo({ [A0]: { status: "modified", headImports: [A1] }, [A1]: { status: "unchanged" } }),
    holds: silent,
  },
  {
    state: "removed import silent",
    plan: repo({ [A0]: { status: "modified", baseImports: [B0] }, [B0]: { status: "unchanged" } }),
    holds: silent,
  },
  {
    state: "unknown base silent",
    plan: repo(
      { [A0]: { status: "modified", headImports: [B0] }, [B0]: { status: "unchanged" } },
      false,
    ),
    holds: (plan) => baseUnknown(plan) && pairsOn(plan, "head").size > 0,
  },
  {
    state: "deleted importer silent",
    plan: repo({ [A0]: { status: "deleted", baseImports: [B0] }, [B0]: { status: "unchanged" } }),
    holds: silent,
  },
];

oracleProperty({
  id: LAW,
  owns: [
    "src/core/analyze/dependency-graph.ts#detectNewModuleDependencies",
    "src/core/analyze/analyze-pr-deep.ts#detectSnapshotRisks",
  ],
  law: {
    statement:
      "For every full repository snapshot, module-dependency-new (medium) fires once per directory pair (from, to) such that some file that is neither a test nor a doc in from imports a file in to at head and no such file in from did at base, citing those files.",
    authority: AUTHORITY,
    limits: LIMITS,
  },
  histories: {
    arbitrary: planArb,
    runs: 50,
    fixedSeeds: [47],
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
      name: "rejects a dependency that a test held before",
      law: LAW,
      history: { constructed: "edge held only by a test before fires" },
      driver: (_plan, observe) => {
        observe("full", []);
        observe("patch", []);
      },
    },
    {
      name: "rejects a signal without a snapshot",
      law: LAW,
      history: { constructed: "new import in a modified file fires" },
      driver: (plan, observe) => {
        observe("full", model(plan));
        observe("patch", model(plan));
      },
    },
  ],
});
