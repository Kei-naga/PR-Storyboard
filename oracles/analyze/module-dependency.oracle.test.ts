/**
 * This oracle owns the promise that `Facts.risks` shows where a PR makes one module depend on
 * another for the first time when the repository asks for it with `risk.module_dependencies: true`,
 * checked on the module-dependency-new signals that `analyzePrDeep(pr, { config, repoSnapshot })`
 * returns. It owns `src/core/analyze/module-dependencies.ts`.
 *
 * ```ts
 * const config = parseStoryboardConfig("risk:\n  module_dependencies: true\n");
 * analyzePrDeep(pr("src/a/m0.ts", '+import { v } from "../b/m0";'), { config, repoSnapshot })
 * // → module-dependency-new (medium) from src/a to src/b, citing src/a/m0.ts
 * analyzePrDeep(pr("src/a/m0.ts", '+import { v } from "../b/m0";'), { repoSnapshot })
 * // → nothing: the repository did not ask for it
 * analyzePrDeep(pr("src/a/m0.test.ts", '+import { v } from "../b/m0";'), { config, repoSnapshot })
 * // → nothing: a test is not part of the module's architecture
 * analyzePrDeep(pr("src/a/m0.ts", '+import { v } from "../b/m0";'), { config })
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
 * are at head, and every changed file, noise included, with its base content at its base path (a
 * renamed file at its previous path). The head is the repository snapshot. A file the snapshot
 * could not read on a side (binary or too large) is not there on that side. On each side, a
 * directory depends on another when a file in it that is neither a test (`*.test.*`), a doc
 * (`*.md`), nor a changed file classified as noise (`*.mock.*`) imports a file that exists
 * on that side in the other directory. A changed noise file still counts as a target.
 *
 * The setting comes before all of that. A pull request that builds a new area adds a dependency
 * with almost every directory, so only a repository that guards its boundaries turns this on.
 *
 * For every repository snapshot with its base commit and every config, when
 * `risk.module_dependencies` is true, module-dependency-new (medium) fires once per directory pair
 * (from, to) such that some file in `from` that is neither a test, a doc, nor a changed file
 * classified as noise imports a file in `to` at head and no such file in `from` did at base, citing
 * those files; a file whose content the snapshot could not read on a side is absent on that side;
 * when it is false or unset, none fires. The rule rests on docs/adr/0002-board-checks-behavior-against-purpose.md and the
 * decision in the law's authority. A break shows up as a new dependency the board does not show,
 * or as one it shows although the module already had it.
 *
 * The model reads each history's construction: twenty path slots over three source directories
 * and a docs directory, which is a directory like any other (issue #168), each slot's status, where it lived when renamed (in some directory, or at
 * the head path of a slot that is new at head), the side it cannot be read on, and the slots it
 * imports on each side, together with the setting. It decides which imports resolve by whether a readable file lives at the
 * imported path on that side; it never parses the rendered code. The driver renders every file, docs included, as TypeScript with relative imports, builds a snapshot the
 * way the git loader does (base content for every changed file it can read, none at all without
 * the base commit), reads the setting from YAML text, runs `analyzePrDeep` with and without it, and records the
 * module-dependency-new signals of both runs.
 *
 * Limits: TypeScript, in Markdown files too, with relative imports only (resolution across languages is owned by
 * dependency-graph.oracle.test.ts); a snapshot without its base commit, and a run without a
 * snapshot, raise nothing; a PR that changes only noise files raises nothing, since
 * `analyzePrDeep` skips deep analysis for it; unchanged files are not classified as noise, so an
 * unchanged `*.mock.*` file counts as module code.
 */

import { posix } from "node:path";
import { differs, type Observation, oracleProperty, pass, violation } from "@tanstack/oracles";
import fc from "fast-check";
import {
  analyzePrDeep,
  type CodeParser,
  createTreeSitterCodeParser,
  type FileContentPair,
  parseStoryboardConfig,
  type RepoAnalysisSnapshot,
} from "../../src/core/analyze/index.js";
import type { FactRiskSignal, PrData } from "../../src/core/schemas/index.js";

const LAW = "module-dependency-new-on-new-edge";
const AUTHORITY =
  "docs/adr/0002-board-checks-behavior-against-purpose.md (architecture boundaries are a specification and constraint change); issue #47; Decision by Kei-naga (GitHub Kei-naga), 2026-12-18: module-dependency-new (medium) fires for each new directory pair whose importer is neither a test, a doc, nor a changed noise file, only with the base commit; a file the snapshot cannot read is absent on that side; issue #84; Decision by Kei-naga (GitHub Kei-naga), 2026-12-22: it fires only when risk.module_dependencies is true; issue #168; Decision by Kei-naga (GitHub Kei-naga), 2026-12-26: an extension (.md, .mdx, .rst, .adoc) alone makes a file a doc, so a docs/ directory decides no role";
const LIMITS =
  "TypeScript, in Markdown files too, with relative imports only; three source directories, a docs directory and five names per directory; a snapshot without its base commit, or a run without a snapshot, raises nothing; a PR that changes only noise files raises nothing, since deep analysis is skipped for it; unchanged files are not classified as noise; no ignore or tests list is configured, whose effect is owned by file-handling.oracle.test.ts.";

const DIRS = ["src/a", "src/b", "src/c", "docs/d"] as const;
const NAMES = ["m0.ts", "m1.ts", "m0.test.ts", "m0.mock.ts", "m0.md"] as const;
const SLOTS = DIRS.length * NAMES.length;

// ---------------------------------------------------------------------------------------------
// The grammar: every slot has a status, a side it may not be readable on, and its imports.
// ---------------------------------------------------------------------------------------------

type Status = "absent" | "unchanged" | "modified" | "added" | "deleted" | "renamed";
type Side = "base" | "head";

interface SlotPlan {
  status: Status;
  prevDir: number;
  /** A renamed file may have lived where another slot, new at head, now lives. */
  prevAs: number | null;
  unreadable: Side | null;
  baseImports: Array<number>;
  headImports: Array<number>;
}

/** What the config says about module dependencies; "no config" passes none at all. */
type Setting = "on" | "off" | "unset" | "no config";

interface Plan {
  slots: Array<SlotPlan>;
  baseKnown: boolean;
  setting: Setting;
}

const importsArb = fc.array(fc.nat({ max: SLOTS - 1 }), { maxLength: 3 });

const slotArb: fc.Arbitrary<SlotPlan> = fc.record({
  status: fc.constantFrom<Status>("absent", "unchanged", "modified", "added", "deleted", "renamed"),
  prevDir: fc.nat({ max: DIRS.length - 1 }),
  prevAs: fc.oneof(
    { arbitrary: fc.constant<number | null>(null), weight: 3 },
    { arbitrary: fc.nat({ max: SLOTS - 1 }), weight: 1 },
  ),
  unreadable: fc.oneof(
    { arbitrary: fc.constant<Side | null>(null), weight: 6 },
    { arbitrary: fc.constantFrom<Side | null>("base", "head"), weight: 1 },
  ),
  baseImports: importsArb,
  headImports: importsArb,
});

const planArb: fc.Arbitrary<Plan> = fc.record({
  slots: fc.array(slotArb, { minLength: SLOTS, maxLength: SLOTS }),
  baseKnown: fc.boolean(),
  setting: fc.oneof(
    { arbitrary: fc.constant<Setting>("on"), weight: 3 },
    { arbitrary: fc.constantFrom<Setting>("off", "unset", "no config"), weight: 1 },
  ),
});

// ---------------------------------------------------------------------------------------------
// Sides: where each slot lives, whether it can be read, and what it imports.
// ---------------------------------------------------------------------------------------------

const nameOf = (i: number): string => NAMES[i % NAMES.length] as string;
const headPath = (i: number): string => `${DIRS[Math.floor(i / NAMES.length)]}/${nameOf(i)}`;
const isMock = (i: number): boolean => nameOf(i).endsWith(".mock.ts");

// A renamed file lived under a name no other slot uses, unless it claims the head path of a slot
// that is not there at base; the first renamed slot to claim a path takes it.
function claims(plan: Plan, i: number): number | null {
  const slot = plan.slots[i] as SlotPlan;
  const k = slot.prevAs;
  if (slot.status !== "renamed" || k === null || k === i) return null;
  const target = (plan.slots[k] as SlotPlan).status;
  if (target !== "added" && target !== "absent") return null;
  const first = plan.slots.findIndex((other) => other.status === "renamed" && other.prevAs === k);
  return first === i ? k : null;
}

function pathOn(plan: Plan, i: number, side: Side): string {
  const slot = plan.slots[i] as SlotPlan;
  if (side === "head" || slot.status !== "renamed") return headPath(i);
  const k = claims(plan, i);
  return k === null ? `${DIRS[slot.prevDir]}/old${i}.ts` : headPath(k);
}

const ON_SIDE: Record<Side, ReadonlySet<Status>> = {
  base: new Set(["unchanged", "modified", "deleted", "renamed"]),
  head: new Set(["unchanged", "modified", "added", "renamed"]),
};

// An unchanged file is the same file on both sides, so it is unreadable on both or on neither.
function readable(plan: Plan, i: number, side: Side): boolean {
  const slot = plan.slots[i] as SlotPlan;
  return (
    ON_SIDE[side].has(slot.status) &&
    (slot.unreadable === null || (slot.status !== "unchanged" && slot.unreadable !== side))
  );
}

// An unchanged file holds the same imports on both sides.
function importsOn(plan: Plan, i: number, side: Side): Array<number> {
  const slot = plan.slots[i] as SlotPlan;
  return side === "base" && slot.status !== "unchanged" ? slot.baseImports : slot.headImports;
}

// An import names the target's head path, so it resolves to whichever readable file lives there.
const resolves = (plan: Plan, j: number, side: Side): boolean =>
  plan.slots.some((_, i) => readable(plan, i, side) && pathOn(plan, i, side) === headPath(j));

function contentOn(plan: Plan, i: number, side: Side): string {
  const from = posix.dirname(pathOn(plan, i, side));
  const lines = importsOn(plan, i, side).map((j) => {
    const spec = posix.relative(from, headPath(j).replace(/\.ts$/, ""));
    return `import { v } from "${spec.startsWith(".") ? spec : `./${spec}`}";`;
  });
  return [...lines, `export const v${i} = 1;`].join("\n");
}

const CHANGED: ReadonlySet<Status> = new Set(["modified", "added", "deleted", "renamed"]);

// ---------------------------------------------------------------------------------------------
// The model: directory pairs on each side, from the construction alone.
// ---------------------------------------------------------------------------------------------

interface ExpectedSignal {
  kind: string;
  severity: string;
  from: string;
  to: string;
  evidence: Array<string>;
}

const compareUtf16 = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

// Rule: tests (`*.test.*`), docs (`*.md`), and changed noise files (`*.mock.*`) do not count
// as importers. Noise is the PR's classification of its own files, so it follows the slot to its
// previous path; an unchanged mock is not classified.
function counts(plan: Plan, i: number, path: string): boolean {
  const noise = CHANGED.has((plan.slots[i] as SlotPlan).status) && isMock(i);
  return !path.endsWith(".md") && !path.includes(".test.") && !noise;
}

interface Pair {
  from: string;
  to: string;
  importers: Set<string>;
}

function pairsOn(plan: Plan, side: Side): Map<string, Pair> {
  const pairs = new Map<string, Pair>();
  for (let i = 0; i < SLOTS; i += 1) {
    const path = pathOn(plan, i, side);
    if (!readable(plan, i, side) || !counts(plan, i, path)) continue;
    for (const j of importsOn(plan, i, side)) {
      if (!resolves(plan, j, side)) continue;
      const from = posix.dirname(path);
      const to = posix.dirname(headPath(j));
      if (from === to) continue;
      const key = JSON.stringify([from, to]);
      const pair = pairs.get(key) ?? { from, to, importers: new Set() };
      pair.importers.add(path);
      pairs.set(key, pair);
    }
  }
  return pairs;
}

// Limit: a PR whose changed files are all noise gets no deep analysis.
const onlyNoise = (plan: Plan): boolean =>
  plan.slots.every((slot, i) => !CHANGED.has(slot.status) || isMock(i));

function model(plan: Plan): Array<ExpectedSignal> {
  if (plan.setting !== "on" || !plan.baseKnown || onlyNoise(plan)) return [];
  const base = pairsOn(plan, "base");
  return [...pairsOn(plan, "head")]
    .filter(([key]) => !base.has(key))
    .map(([, { from, to, importers }]) => ({
      kind: "module-dependency-new",
      severity: "medium",
      from,
      to,
      evidence: [...importers].sort(compareUtf16),
    }))
    .sort((a, b) => compareUtf16(a.from, b.from) || compareUtf16(a.to, b.to));
}

// ---------------------------------------------------------------------------------------------
// The driver: a snapshot built the way the git loader builds it.
// ---------------------------------------------------------------------------------------------

const parser: CodeParser = await createTreeSitterCodeParser();

const CONFIG_YAML: Record<Exclude<Setting, "no config">, string> = {
  on: "risk:\n  module_dependencies: true\n",
  off: "risk:\n  module_dependencies: false\n",
  unset: "risk:\n  auth_paths: []\n",
};

function toInputs(plan: Plan): { pr: PrData; repoSnapshot: RepoAnalysisSnapshot } {
  const repoFiles: Array<{ path: string; content: string }> = [];
  const baseFiles: Array<{ path: string; content: string }> = [];
  const changedFilePairs: Array<FileContentPair> = [];
  const files: PrData["files"] = [];
  plan.slots.forEach((slot, i) => {
    if (readable(plan, i, "head")) {
      repoFiles.push({ path: headPath(i), content: contentOn(plan, i, "head") });
    }
    if (!CHANGED.has(slot.status)) return;
    const status = slot.status as FileContentPair["status"];
    const base = ON_SIDE.base.has(slot.status) ? contentOn(plan, i, "base") : "";
    const head = ON_SIDE.head.has(slot.status) ? contentOn(plan, i, "head") : "";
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
    const baseRead = readable(plan, i, "base");
    if (baseRead) baseFiles.push({ path: pathOn(plan, i, "base"), content: base });
    // The loader pairs only the files the PR does not classify as noise.
    if (isMock(i)) return;
    changedFilePairs.push({
      path: headPath(i),
      status,
      ...(previousPath !== undefined ? { previousPath } : {}),
      ...(slot.status === "added" ? { baseContent: "" } : baseRead ? { baseContent: base } : {}),
      ...(slot.status === "deleted"
        ? { headContent: "" }
        : readable(plan, i, "head")
          ? { headContent: head }
          : {}),
      patch,
    });
  });
  return {
    pr: {
      schemaVersion: 3,
      repo: "example/pr-storyboard",
      pullRequest: {
        number: 47,
        title: "Move modules",
        body: "",
      },
      baseSha: "1111111",
      headSha: "2222222",
      commits: [{ sha: "2222222", message: "Move modules" }],
      files,
    },
    repoSnapshot: {
      trackedFiles: repoFiles.map((file) => file.path),
      repoFiles,
      changedFilePairs,
      ...(plan.baseKnown ? { baseFiles } : {}),
    },
  };
}

const toObserved = (risks: ReadonlyArray<FactRiskSignal>): Array<ExpectedSignal> =>
  risks
    .filter((risk) => risk.kind === "module-dependency-new")
    .map(({ constraint: _area, hardToReverse: _hard, evidence, ...values }) => ({
      ...values,
      evidence: evidence.map((ref) => ref.path),
    }));

async function drive(
  plan: Plan,
  observe: (checkpoint: string, value: unknown) => void,
): Promise<void> {
  const { pr, repoSnapshot } = toInputs(plan);
  try {
    const options =
      plan.setting === "no config"
        ? { parser }
        : { parser, config: parseStoryboardConfig(CONFIG_YAML[plan.setting]) };
    observe("full", toObserved((await analyzePrDeep(pr, { ...options, repoSnapshot })).risks));
    observe("patch", toObserved((await analyzePrDeep(pr, options)).risks));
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
const A0_MOCK = 3;
const A0_DOC = 4;
const B0 = 5;
const B1 = 6;
const B0_TEST = 7;
const B0_MOCK = 8;
const C0 = 10;
const D0 = 15;

const empty = (): SlotPlan => ({
  status: "absent",
  prevDir: 0,
  prevAs: null,
  unreadable: null,
  baseImports: [],
  headImports: [],
});

function repo(
  set: Record<number, Partial<SlotPlan> & { status: Status }>,
  baseKnown = true,
  setting: Setting = "on",
): Plan {
  return {
    slots: Array.from({ length: SLOTS }, (_, i) => ({ ...empty(), ...(set[i] ?? {}) })),
    baseKnown,
    setting,
  };
}

interface Construction {
  state: string;
  plan: Plan;
  holds: (plan: Plan) => boolean;
}

const fires = (plan: Plan): boolean => model(plan).length > 0;
const silent = (plan: Plan): boolean =>
  plan.setting === "on" && !fires(plan) && plan.slots.some((s) => CHANGED.has(s.status));

// Everything but the setting asks for a signal.
const silencedBy =
  (setting: Setting) =>
  (plan: Plan): boolean =>
    plan.setting === setting && fires({ ...plan, setting: "on" });
const NEW_EDGE: Parameters<typeof repo>[0] = {
  [A0]: { status: "modified", headImports: [B0] },
  [B0]: { status: "unchanged" },
};

const CASES: ReadonlyArray<Construction> = [
  {
    state: "setting off silent",
    plan: repo(NEW_EDGE, true, "off"),
    holds: silencedBy("off"),
  },
  {
    state: "setting unset silent",
    plan: repo(NEW_EDGE, true, "unset"),
    holds: silencedBy("unset"),
  },
  {
    state: "no config silent",
    plan: repo(NEW_EDGE, true, "no config"),
    holds: silencedBy("no config"),
  },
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
    state: "unreadable file elsewhere does not hide it fires",
    plan: repo({
      [A0]: { status: "modified", headImports: [B0] },
      [B0]: { status: "unchanged" },
      [C0]: { status: "modified", unreadable: "base" },
    }),
    holds: (plan) => fires(plan) && plan.slots.some((s) => s.unreadable !== null),
  },
  {
    state: "file unreadable at base reads as absent fires",
    plan: repo({
      [A0]: { status: "modified", unreadable: "base", baseImports: [B0], headImports: [B0] },
      [B0]: { status: "unchanged" },
    }),
    holds: (plan) => fires(plan) && plan.slots.some((s) => s.unreadable === "base"),
  },
  {
    state: "changed mock beside new module code fires without it",
    plan: repo({
      [A0]: { status: "added", headImports: [B0] },
      [A0_MOCK]: { status: "added", headImports: [B0] },
      [B0]: { status: "unchanged" },
    }),
    holds: (plan) => fires(plan) && model(plan).every((s) => s.evidence.length === 1),
  },
  {
    state: "new file at the old path of a renamed mock fires",
    plan: repo({
      [A0_MOCK]: { status: "renamed", prevAs: A0 },
      [A0]: { status: "added", headImports: [B0] },
      [B0]: { status: "unchanged" },
    }),
    holds: (plan) => fires(plan) && claims(plan, A0_MOCK) === A0,
  },
  {
    state: "module renamed from where a new mock lives silent",
    plan: repo({
      [A0]: { status: "renamed", prevAs: A0_MOCK, baseImports: [B0], headImports: [B0] },
      [A0_MOCK]: { status: "added" },
      [B0]: { status: "unchanged" },
    }),
    holds: (plan) => silent(plan) && claims(plan, A0) === A0_MOCK,
  },
  {
    state: "noise-only PR silent",
    plan: repo({
      [A0]: { status: "unchanged", headImports: [B0_MOCK] },
      [B0_MOCK]: { status: "added" },
    }),
    holds: (plan) =>
      plan.setting === "on" &&
      onlyNoise(plan) &&
      pairsOn(plan, "head").size > pairsOn(plan, "base").size,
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
    state: "dependency held by an unchanged mock silent",
    plan: repo({
      [A0]: { status: "modified", headImports: [B0] },
      [A0_MOCK]: { status: "unchanged", headImports: [B1] },
      [B0]: { status: "unchanged" },
      [B1]: { status: "unchanged" },
    }),
    holds: silent,
  },
  {
    state: "changed mock importer silent",
    plan: repo({
      [A0_MOCK]: { status: "modified", headImports: [B0] },
      [B0]: { status: "unchanged" },
    }),
    holds: silent,
  },
  {
    state: "changed mock target silent",
    plan: repo({
      [A0]: { status: "unchanged", headImports: [B0_MOCK] },
      [B0_MOCK]: { status: "modified" },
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
    plan: repo({
      [A0_DOC]: { status: "modified", headImports: [B0] },
      [B0]: { status: "unchanged" },
    }),
    holds: silent,
  },
  {
    state: "docs directory importer fires",
    plan: repo({ [D0]: { status: "modified", headImports: [A0] }, [A0]: { status: "unchanged" } }),
    holds: (plan) => model(plan).some((s) => s.from === "docs/d"),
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
    state: "no base commit silent",
    plan: repo(
      { [A0]: { status: "modified", headImports: [B0] }, [B0]: { status: "unchanged" } },
      false,
    ),
    holds: (plan) => plan.setting === "on" && !plan.baseKnown && pairsOn(plan, "head").size > 0,
  },
  {
    state: "deleted importer silent",
    plan: repo({ [A0]: { status: "deleted", baseImports: [B0] }, [B0]: { status: "unchanged" } }),
    holds: silent,
  },
];

oracleProperty({
  id: LAW,
  owns: ["src/core/analyze/module-dependencies.ts"],
  law: {
    statement:
      "For every repository snapshot with its base commit and every config, when risk.module_dependencies is true, module-dependency-new (medium) fires once per directory pair (from, to) such that some file in from that is neither a test, a doc, nor a changed file classified as noise imports a file in to at head and no such file in from did at base, citing those files; a file whose content the snapshot could not read on a side is absent on that side; when it is false or unset, none fires.",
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
      name: "rejects a signal nobody asked for",
      law: LAW,
      history: { constructed: "setting unset silent" },
      driver: (plan, observe) => {
        observe("full", model({ ...plan, setting: "on" }));
        observe("patch", []);
      },
    },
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
    {
      name: "rejects citing a changed mock",
      law: LAW,
      history: { constructed: "changed mock beside new module code fires without it" },
      driver: (plan, observe) => {
        const wrong = model(plan).map((s) => ({
          ...s,
          evidence: [...s.evidence, headPath(A0_MOCK)].sort(compareUtf16),
        }));
        observe("full", wrong);
        observe("patch", []);
      },
    },
  ],
});
