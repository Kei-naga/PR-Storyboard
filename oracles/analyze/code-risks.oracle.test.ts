/**
 * This oracle owns `detectPublicApiChanges` and `detectOverEngineeringSignals`'s deterministic
 * risk-signal promises for shallow public API export diffs and fact-side over-engineering signals,
 * checked on the `FactRiskSignal[]` arrays returned by both functions. It owns
 * `src/core/analyze/public-api.ts` and `src/core/analyze/over-engineering.ts`.
 *
 * ```ts
 * detectPublicApiChanges([fileWhereExportAdded], parser, ["src/index.ts"]) // when that file is src/index.ts
 * // → [{ kind: "public-api", severity: "high", title: "Public API changed in src/index.ts", detail: "Added: ...", evidence: [{ path }] }]
 *
 * detectPublicApiChanges([fileWhereExportRemoved], parser, ["src/index.ts"]) // when that file is elsewhere
 * // → [{ kind: "export-change", severity: "low", title: "Exports changed in ...", detail: "Removed: ...", evidence: [{ path }] }]
 *
 * detectPublicApiChanges([fileWhereOnlyFunctionBodyOrPrivateHelperChanged], parser)
 * // → []
 *
 * detectOverEngineeringSignals(repoWithNewInterfaceAndOneClass, changedPairs, parser)
 * // → [{ kind: "over-engineering", severity: "low", title: 'Single-implementation abstraction "..." in ...', evidence: [{ path }] }]
 *
 * detectOverEngineeringSignals(repoWithNewUnusedExportInNonEntrypoint, changedPairs, parser)
 * // → [{ kind: "over-engineering", severity: "low", title: "Unused new export in ...", detail: "Unused exports: ...", evidence: [{ path }] }]
 * ```
 *
 * Why is adding an optional member to an exported interface, or one more `export * from` line in a
 * barrel, not a high breaking change? A detector that reads severity off the export diff calls any
 * changed signature text breaking, so these compatible edits in files no package publishes become
 * hard-to-reverse API breaks, and every `export *` line shares the one name `*`, so adding one
 * looks like changing all of them. A naive public-API detector also fires on internal refactoring
 * or formatting changes, omits sorted symbol breakdowns in `detail`, or ignores patch-only
 * fallback when full file snapshots are absent. A naive over-engineering detector flags plain DTO
 * interfaces with zero implementations, flags ports that have one production adapter plus one test
 * fake, treats any named import as a wildcard covering all exports in the file, or flags barrel
 * `index.ts` re-exports as unused.
 *
 * Four mechanisms govern these detectors: shallow export table diffing (comparing base vs head
 * exported symbol names, kinds, and normalized signatures including overloads, with each
 * `export * from` source as its own export, falling back to patch `+`/`-` lines excluding
 * `+++ `/`--- ` diff headers when full snapshots are absent), the configured surface (the public
 * API paths of `.pr-storyboard.yml`, which alone decide whether an export change is a contract change),
 * repository-wide abstraction implementation counting (flagging newly added interfaces/abstract
 * classes/traits with strictly 1 concrete implementation across all repo files including tests),
 * and unused-export scanning (flagging newly added exports in non-test, non-doc, non-entrypoint files that
 * no other repository file imports or references within the same Go package).
 *
 * For every changed non-noise source file that is neither a test nor a doc file (those roles are
 * owned by risk-file-roles.oracle.test.ts), `detectPublicApiChanges` emits one signal iff exported
 * symbol names, kinds, or normalized signatures changed between base and head (or patch sides when
 * snapshots are absent), and emits no signal when only internal declarations, comments,
 * whitespace, function bodies, or the order of `export *` lines change
 * (docs/adr/0005-deterministic-shallow-analysis.md; Decision by Kei-naga (GitHub Kei-naga), 2026-12-12).
 * The signal is `public-api` with severity `"high"` when the file's path or previous path matches
 * a configured public API path, whatever the change, and `export-change` with severity `"low"`
 * otherwise; how an export changed never sets the severity, since telling a compatible change from a
 * breaking one needs each language's type system. Callers import a module by its path, so a surface
 * file that is only renamed still raises `public-api`, its detail starting with
 * `Renamed from <previous path>`, while a rename off the surface raises nothing. `detail` lists
 * sorted removed/changed/added symbols, an `export-change` ends with a note while
 * `risk.public_api_paths` is unset (an explicit empty list declares that nothing is published, so
 * it carries none), and `evidence` cites only the changed file path (docs/adr/0025-public-api-surface-from-config.md; Decision by Kei-naga (GitHub
 * Kei-naga), 2026-12-20). A caller who sees a high signal for an internal file, or a low one for
 * the configured entry point, gets the hard-to-reverse marker on the wrong change.
 *
 * For every repository snapshot and PR, `detectOverEngineeringSignals` emits an `over-engineering`
 * signal for a newly added abstraction iff it did not exist in base and has strictly 1 concrete
 * implementation across the repository snapshot (including tests); pre-existing abstractions,
 * abstractions with 2+ implementations, and plain data interfaces with 0 implementations emit no
 * signal (docs/adr/0005-deterministic-shallow-analysis.md; Decision by Kei-naga (GitHub Kei-naga), 2026-12-12).
 *
 * For every repository snapshot and PR, `detectOverEngineeringSignals` emits an `over-engineering`
 * signal for a newly added export in a non-test, non-entrypoint file iff no other file in the
 * repository snapshot imports or references it; entrypoint/barrel files (`index.*`, `main.*`,
 * `bin.*`, `mod.rs`, `lib.rs`), test files, pre-existing exports, and referenced exports emit no
 * signal (docs/adr/0005-deterministic-shallow-analysis.md; Decision by Kei-naga (GitHub Kei-naga), 2026-12-12).
 *
 * For every input (including syntactically broken files), both detectors never throw and produce
 * identical UTF-16 sorted risk signals regardless of input file order (docs/adr/0010-test-strategy.md;
 * Decision by Kei-naga (GitHub Kei-naga), 2026-12-12).
 *
 * The model predicts expected risk signals (kind, severity, title, detail, evidence paths) directly
 * from scenario descriptors without calling either detector or the parser: each public-api
 * scenario states which exports it removed, changed, and added and whether it was renamed, and the
 * configured surface (unset, an empty list, a near-miss path, the file's own path, or its previous
 * path) picks the kind and severity. Constructed histories
 * cover added/removed/signature-changed/overloaded exports, added, removed, and reordered
 * `export *` lines, an optional interface member, renames onto and off the surface, multi-symbol
 * sorted breakdowns,
 * head-only and base-only snapshots, body-only edits, patch-only fallback with diff headers,
 * multi-language exports (TS/Python/Go/Rust fallback), 0/1/2-implementation abstractions including
 * test fakes, partial named imports, Go same-package vs cross-directory references, entrypoint and
 * test-file exclusions, malformed syntax, and input permutations.
 *
 * Limits: Shallow syntactic extraction without full type-checker resolution; dynamic reflection or
 * runtime string-based symbol lookups are not tracked as references.
 */

import { differs, type Observation, oracleProperty, pass, violation } from "@tanstack/oracles";
import fc from "fast-check";
import {
  createTreeSitterCodeParser,
  detectOverEngineeringSignals,
  detectPublicApiChanges,
  type FileContentPair,
  type RepoFileSnapshot,
} from "../../src/core/analyze/index.js";
import type { FactRiskSignal } from "../../src/core/schemas/index.js";

const parser = await createTreeSitterCodeParser();

const AUTHORITY_PUBLIC_API =
  "docs/adr/0005-deterministic-shallow-analysis.md; Decision by Kei-naga (GitHub Kei-naga), 2026-12-12: for files that are neither tests nor docs (issue #32), detectPublicApiChanges emits public-api iff exports are added, removed, or change signature/kind; body-only and non-exported edits emit nothing";
const AUTHORITY_PUBLIC_API_SEVERITY =
  'docs/adr/0025-public-api-surface-from-config.md; issue #112; Decision by Kei-naga (GitHub Kei-naga), 2026-12-20: severity comes from the configured public API surface (risk.public_api_paths), never from how an export changed: an export change in a file on it is public-api high, any other export change is export-change low with a note while risk.public_api_paths is unset (an explicit empty list carries none); a renamed file is on the surface when its path or previous path matches, and a rename alone of such a file is public-api high whose detail starts with "Renamed from <previous path>"; each export-star source is its own export; detail lists sorted symbol changes and evidence cites only the changed file path';
const AUTHORITY_SINGLE_IMPL =
  "docs/adr/0005-deterministic-shallow-analysis.md; Decision by Kei-naga (GitHub Kei-naga), 2026-12-12: over-engineering fires for a newly added abstraction with strictly 1 implementation across repoFiles (including tests), ignoring 0-impl DTOs, 2+-impl abstractions, and pre-existing abstractions";
const AUTHORITY_UNUSED_EXPORT =
  "docs/adr/0005-deterministic-shallow-analysis.md; Decision by Kei-naga (GitHub Kei-naga), 2026-12-12: over-engineering fires for newly added exports in non-test, non-entrypoint files with 0 external importers in repoFiles";
const AUTHORITY_DETERMINISM =
  "docs/adr/0010-test-strategy.md; Decision by Kei-naga (GitHub Kei-naga), 2026-12-12: code risk detectors never throw on malformed syntax and produce identical UTF-16 sorted signals regardless of file order";

interface ExpectedRisk {
  kind: string;
  severity: string;
  title: string;
  detail: string;
  evidencePaths: ReadonlyArray<string>;
}

type PublicApiCaseKind =
  | "ts-export-added"
  | "ts-export-removed"
  | "ts-export-signature-changed"
  | "ts-export-kind-changed"
  | "ts-overload-signature-changed"
  | "ts-multi-change-sorted-detail"
  | "ts-head-only-added-file"
  | "ts-base-only-deleted-file"
  | "ts-modified-head-only-uses-patch"
  | "ts-modified-base-only-uses-patch"
  | "ts-modified-one-sided-no-patch-skipped"
  | "ts-body-and-comment-only"
  | "ts-private-only-changed"
  | "python-def-signature-changed"
  | "go-exported-func-added"
  | "rust-fallback-pub-fn-removed"
  | "patch-only-export-added"
  | "patch-only-export-removed"
  | "no-content-no-patch"
  | "ts-star-reexport-added"
  | "ts-star-reexport-removed"
  | "ts-star-reexport-reordered"
  | "ts-interface-optional-member-added"
  | "ts-function-moved-to-reexport"
  | "ts-renamed-exports-same"
  | "ts-renamed-export-changed"
  | "ts-renamed-without-content";

// Where the configured public API paths put the scenario's files: no paths configured, an explicit
// empty list, paths that match none of them, each file's own (new) path, or each file's previous
// path (its own path when it was not renamed).
type PublicApiSurface = "unset" | "empty" | "elsewhere" | "this-file" | "previous-path";

interface PublicApiPlan {
  kind: PublicApiCaseKind;
  variant: number;
  surface: PublicApiSurface;
}

type SingleImplCaseKind =
  | "new-interface-one-impl"
  | "new-abstract-class-one-impl"
  | "new-interface-two-impls-with-test-fake"
  | "new-dto-interface-zero-impls"
  | "preexisting-interface-one-impl"
  | "modified-missing-base-content-ignored"
  | "new-rust-trait-one-impl"
  | "empty-repo-snapshot";

interface SingleImplPlan {
  kind: SingleImplCaseKind;
  variant: number;
}

type UnusedExportCaseKind =
  | "new-export-unused"
  | "partial-named-import-leaves-other-unused"
  | "side-effect-import-leaves-export-unused"
  | "new-export-used-by-named-import"
  | "new-export-used-by-namespace-import"
  | "new-export-used-by-test-file"
  | "new-export-in-index-barrel-ignored"
  | "new-export-in-main-entry-ignored"
  | "new-export-in-test-file-ignored"
  | "preexisting-export-unused-ignored"
  | "modified-missing-base-content-ignored"
  | "go-same-package-used"
  | "go-unused-export-ignores-other-dir-and-non-go";

interface UnusedExportPlan {
  kind: UnusedExportCaseKind;
  variant: number;
}

interface DeterminismPlan {
  apiKind: PublicApiCaseKind;
  unusedKind: UnusedExportCaseKind;
  includeMalformed: boolean;
  permutation: "reverse" | "rotate";
}

const publicApiKindArb: fc.Arbitrary<PublicApiCaseKind> = fc.constantFrom(
  "ts-export-added" as const,
  "ts-export-removed" as const,
  "ts-export-signature-changed" as const,
  "ts-export-kind-changed" as const,
  "ts-overload-signature-changed" as const,
  "ts-multi-change-sorted-detail" as const,
  "ts-head-only-added-file" as const,
  "ts-base-only-deleted-file" as const,
  "ts-modified-head-only-uses-patch" as const,
  "ts-modified-base-only-uses-patch" as const,
  "ts-modified-one-sided-no-patch-skipped" as const,
  "ts-body-and-comment-only" as const,
  "ts-private-only-changed" as const,
  "python-def-signature-changed" as const,
  "go-exported-func-added" as const,
  "rust-fallback-pub-fn-removed" as const,
  "patch-only-export-added" as const,
  "patch-only-export-removed" as const,
  "no-content-no-patch" as const,
  "ts-star-reexport-added" as const,
  "ts-star-reexport-removed" as const,
  "ts-star-reexport-reordered" as const,
  "ts-interface-optional-member-added" as const,
  "ts-function-moved-to-reexport" as const,
  "ts-renamed-exports-same" as const,
  "ts-renamed-export-changed" as const,
  "ts-renamed-without-content" as const,
);

const publicApiPlanArb: fc.Arbitrary<PublicApiPlan> = fc.record({
  kind: publicApiKindArb,
  variant: fc.integer({ min: 1, max: 5 }),
  surface: fc.constantFrom(
    "unset" as const,
    "empty" as const,
    "elsewhere" as const,
    "this-file" as const,
    "previous-path" as const,
  ),
});

const singleImplKindArb: fc.Arbitrary<SingleImplCaseKind> = fc.constantFrom(
  "new-interface-one-impl" as const,
  "new-abstract-class-one-impl" as const,
  "new-interface-two-impls-with-test-fake" as const,
  "new-dto-interface-zero-impls" as const,
  "preexisting-interface-one-impl" as const,
  "modified-missing-base-content-ignored" as const,
  "new-rust-trait-one-impl" as const,
  "empty-repo-snapshot" as const,
);

const singleImplPlanArb: fc.Arbitrary<SingleImplPlan> = fc.record({
  kind: singleImplKindArb,
  variant: fc.integer({ min: 1, max: 5 }),
});

const unusedExportKindArb: fc.Arbitrary<UnusedExportCaseKind> = fc.constantFrom(
  "new-export-unused" as const,
  "partial-named-import-leaves-other-unused" as const,
  "side-effect-import-leaves-export-unused" as const,
  "new-export-used-by-named-import" as const,
  "new-export-used-by-namespace-import" as const,
  "new-export-used-by-test-file" as const,
  "new-export-in-index-barrel-ignored" as const,
  "new-export-in-main-entry-ignored" as const,
  "new-export-in-test-file-ignored" as const,
  "preexisting-export-unused-ignored" as const,
  "modified-missing-base-content-ignored" as const,
  "go-same-package-used" as const,
  "go-unused-export-ignores-other-dir-and-non-go" as const,
);

const unusedExportPlanArb: fc.Arbitrary<UnusedExportPlan> = fc.record({
  kind: unusedExportKindArb,
  variant: fc.integer({ min: 1, max: 5 }),
});

const determinismPlanArb: fc.Arbitrary<DeterminismPlan> = fc.record({
  apiKind: publicApiKindArb,
  unusedKind: unusedExportKindArb,
  includeMalformed: fc.boolean(),
  permutation: fc.constantFrom("reverse" as const, "rotate" as const),
});

function toRiskSignatures(risks: ReadonlyArray<FactRiskSignal>): Array<ExpectedRisk> {
  return [...risks]
    .map((r) => ({
      kind: r.kind,
      severity: r.severity,
      title: r.title,
      detail: r.detail ?? "",
      evidencePaths: r.evidence.map((e) => e.path),
    }))
    .sort((a, b) => (a.title < b.title ? -1 : a.title > b.title ? 1 : 0));
}

function getObs(
  observations: ReadonlyArray<Observation>,
  checkpoint: string,
  lawId: string,
): { ok: true; value: unknown } | { ok: false; result: ReturnType<typeof violation> } {
  const threw = observations.find((entry) => entry.checkpoint === "threw");
  if (threw !== undefined) {
    return {
      ok: false,
      result: violation("threw", "detector threw unexpectedly", lawId, {
        actual: threw.value,
        expected: "returns FactRiskSignal[] without throwing",
      }),
    };
  }
  const found = observations.find((entry) => entry.checkpoint === checkpoint);
  if (found === undefined) {
    return {
      ok: false,
      result: violation(checkpoint, `missing observation at ${checkpoint}`, lawId, {
        actual: undefined,
        expected: checkpoint,
      }),
    };
  }
  return { ok: true, value: found.value };
}

// What one scenario file's exports did between base and head, by export name; a `export * from`
// line is named by its source. A renamed file is listed even when its exports did not change.
interface ExportChange {
  path: string;
  previousPath?: string;
  removed: ReadonlyArray<string>;
  changed: ReadonlyArray<string>;
  added: ReadonlyArray<string>;
}

function materializePublicApiScenario(plan: Pick<PublicApiPlan, "kind" | "variant">): {
  files: Array<FileContentPair>;
  exportChanges: Array<ExportChange>;
} {
  const s = `v${plan.variant}`;
  switch (plan.kind) {
    case "ts-export-added": {
      const path = `src/api/add-${s}.ts`;
      return {
        files: [
          {
            path,
            status: "modified",
            baseContent: "export function existing(a: number): number { return a; }\n",
            headContent:
              "export function existing(a: number): number { return a; }\nexport function added(b: string): boolean { return b.length > 0; }\n",
          },
        ],
        exportChanges: [{ path, removed: [], changed: [], added: ["added"] }],
      };
    }
    case "ts-export-removed": {
      const path = `src/api/rem-${s}.ts`;
      return {
        files: [
          {
            path,
            status: "modified",
            baseContent:
              "export function keep(): void {}\nexport function legacy(x: string): void {}\n",
            headContent: "export function keep(): void {}\n",
          },
        ],
        exportChanges: [{ path, removed: ["legacy"], changed: [], added: [] }],
      };
    }
    case "ts-export-signature-changed": {
      const path = `src/api/sig-${s}.ts`;
      return {
        files: [
          {
            path,
            status: "modified",
            baseContent: "export function parse(input: string): number { return input.length; }\n",
            headContent:
              "export function parse(input: string, strict: boolean): number { return strict ? 1 : input.length; }\n",
          },
        ],
        exportChanges: [{ path, removed: [], changed: ["parse"], added: [] }],
      };
    }
    case "ts-export-kind-changed": {
      const path = `src/api/kind-${s}.ts`;
      return {
        files: [
          {
            path,
            status: "modified",
            baseContent: "export const Token = 'abc';\n",
            headContent: "export function Token(): string { return 'abc'; }\n",
          },
        ],
        exportChanges: [{ path, removed: [], changed: ["Token"], added: [] }],
      };
    }
    case "ts-overload-signature-changed": {
      const path = `src/api/overload-${s}.ts`;
      return {
        files: [
          {
            path,
            status: "modified",
            baseContent: [
              "export function decode(v: string): string;",
              "export function decode(v: number): number;",
              "export function decode(v: unknown): unknown { return v; }",
            ].join("\n"),
            headContent: [
              "export function decode(v: string): string;",
              "export function decode(v: boolean): boolean;",
              "export function decode(v: unknown): unknown { return v; }",
            ].join("\n"),
          },
        ],
        exportChanges: [{ path, removed: [], changed: ["decode"], added: [] }],
      };
    }
    case "ts-multi-change-sorted-detail": {
      const path = `src/api/multi-${s}.ts`;
      return {
        files: [
          {
            path,
            status: "modified",
            baseContent: [
              "export function zRem(): void {}",
              "export function aRem(): void {}",
              "export function zChg(a: string): void {}",
              "export function aChg(a: string): void {}",
            ].join("\n"),
            headContent: [
              "export function zChg(a: number): void {}",
              "export function aChg(a: number): void {}",
              "export function zAdd(): void {}",
              "export function aAdd(): void {}",
            ].join("\n"),
          },
        ],
        exportChanges: [
          { path, removed: ["aRem", "zRem"], changed: ["aChg", "zChg"], added: ["aAdd", "zAdd"] },
        ],
      };
    }
    case "ts-head-only-added-file": {
      const path = `src/api/new-${s}.ts`;
      return {
        files: [
          {
            path,
            status: "added",
            headContent: "export function created(): number { return 1; }\n",
          },
        ],
        exportChanges: [{ path, removed: [], changed: [], added: ["created"] }],
      };
    }
    case "ts-base-only-deleted-file": {
      const path = `src/api/del-${s}.ts`;
      return {
        files: [
          {
            path,
            status: "deleted",
            baseContent: "export function gone(): number { return 1; }\n",
          },
        ],
        exportChanges: [{ path, removed: ["gone"], changed: [], added: [] }],
      };
    }
    case "ts-modified-head-only-uses-patch": {
      const path = `src/api/partial-head-${s}.ts`;
      return {
        files: [
          {
            path,
            status: "modified",
            headContent:
              "export function keep(): number { return 1; }\nexport function addedFn(): void {}\n",
            patch: [
              "@@ -1,2 +1,2 @@",
              " export function keep(): number { return 1; }",
              "-export function droppedFn(): void {}",
              "+export function addedFn(): void {}",
            ].join("\n"),
          },
        ],
        exportChanges: [{ path, removed: ["droppedFn"], changed: [], added: ["addedFn"] }],
      };
    }
    case "ts-modified-base-only-uses-patch": {
      const path = `src/api/partial-base-${s}.ts`;
      return {
        files: [
          {
            path,
            status: "modified",
            baseContent:
              "export function keep(): number { return 1; }\nexport function stable(): void {}\n",
            patch: [
              "@@ -1,2 +1,3 @@",
              " export function keep(): number { return 1; }",
              " export function stable(): void {}",
              "+export function extraFn(): void {}",
            ].join("\n"),
          },
        ],
        exportChanges: [{ path, removed: [], changed: [], added: ["extraFn"] }],
      };
    }
    case "ts-modified-one-sided-no-patch-skipped": {
      const path = `src/api/partial-nopatch-${s}.ts`;
      return {
        files: [
          {
            path,
            status: "modified",
            headContent: "export function preExisting(): number { return 1; }\n",
          },
        ],
        exportChanges: [],
      };
    }
    case "ts-body-and-comment-only": {
      const path = `src/api/body-${s}.ts`;
      return {
        files: [
          {
            path,
            status: "modified",
            baseContent: "export function compute(x: number): number {\n  return x + 1;\n}\n",
            headContent:
              "// updated implementation\nexport function compute(x: number): number {\n  const doubled = x * 2;\n  return doubled;\n}\n",
          },
        ],
        exportChanges: [],
      };
    }
    case "ts-private-only-changed": {
      const path = `src/api/priv-${s}.ts`;
      return {
        files: [
          {
            path,
            status: "modified",
            baseContent:
              "function helper(a: number) { return a; }\nexport function run(x: number): number { return helper(x); }\n",
            headContent:
              "function helper(a: number, b: number) { return a + b; }\nconst SECRET = 1;\nexport function run(x: number): number { return helper(x, SECRET); }\n",
          },
        ],
        exportChanges: [],
      };
    }
    case "python-def-signature-changed": {
      const path = `pkg/api/svc_${s}.py`;
      return {
        files: [
          {
            path,
            status: "modified",
            baseContent: "def fetch(url: str) -> str:\n    return url\n",
            headContent: "def fetch(url: str, timeout: int = 10) -> str:\n    return url\n",
          },
        ],
        exportChanges: [{ path, removed: [], changed: ["fetch"], added: [] }],
      };
    }
    case "go-exported-func-added": {
      const path = `internal/api/handler_${s}.go`;
      return {
        files: [
          {
            path,
            status: "modified",
            baseContent: "package api\nfunc helper() {}\n",
            headContent:
              "package api\nfunc helper() {}\nfunc Serve(addr string) error { return nil }\n",
          },
        ],
        exportChanges: [{ path, removed: [], changed: [], added: ["Serve"] }],
      };
    }
    case "rust-fallback-pub-fn-removed": {
      const path = `src/lib_${s}.rs`;
      return {
        files: [
          {
            path,
            status: "modified",
            baseContent: "pub fn connect(host: &str) -> bool { true }\nfn internal() {}\n",
            headContent: "fn internal() {}\n",
          },
        ],
        exportChanges: [{ path, removed: ["connect"], changed: [], added: [] }],
      };
    }
    case "patch-only-export-added": {
      const path = `src/a/*b/add-${s}.ts`;
      return {
        files: [
          {
            path,
            status: "modified",
            patch: [
              `--- a/${path}`,
              `+++ b/${path}`,
              "@@ -1,1 +1,3 @@",
              " export const a = 1;",
              "+export function addedFromPatch(x: string): void {}",
              "+/* trailing doc */",
            ].join("\n"),
          },
        ],
        exportChanges: [{ path, removed: [], changed: [], added: ["addedFromPatch"] }],
      };
    }
    case "patch-only-export-removed": {
      const path = `src/a/*b/rem-${s}.ts`;
      return {
        files: [
          {
            path,
            status: "modified",
            patch: [
              `--- a/${path}`,
              `+++ b/${path}`,
              "@@ -1,3 +1,1 @@",
              "-export function droppedFromPatch(x: number): void {}",
              "-/* trailing doc */",
              " export const keep = 1;",
            ].join("\n"),
          },
        ],
        exportChanges: [{ path, removed: ["droppedFromPatch"], changed: [], added: [] }],
      };
    }
    case "no-content-no-patch":
      return {
        files: [{ path: `src/empty/bin-${s}.ts`, status: "modified" }],
        exportChanges: [],
      };
    case "ts-star-reexport-added": {
      // The PR #111 barrel: one more `export *` line beside two that stay.
      const path = `src/core/index-${s}.ts`;
      return {
        files: [
          {
            path,
            status: "modified",
            baseContent: 'export * from "./a.js";\nexport * from "./b.js";\n',
            headContent:
              'export * from "./a.js";\nexport * from "./b.js";\nexport * from "./publish/index.js";\n',
          },
        ],
        exportChanges: [{ path, removed: [], changed: [], added: ["* from ./publish/index.js"] }],
      };
    }
    case "ts-star-reexport-removed": {
      const path = `src/core/index-${s}.ts`;
      return {
        files: [
          {
            path,
            status: "modified",
            baseContent: 'export * from "./a.js";\nexport * from "./b.js";\n',
            headContent: 'export * from "./a.js";\n',
          },
        ],
        exportChanges: [{ path, removed: ["* from ./b.js"], changed: [], added: [] }],
      };
    }
    case "ts-star-reexport-reordered": {
      const path = `src/core/index-${s}.ts`;
      return {
        files: [
          {
            path,
            status: "modified",
            baseContent: 'export * from "./a.js";\nexport * from "./b.js";\n',
            headContent: 'export * from "./b.js";\nexport * from "./a.js";\n',
          },
        ],
        exportChanges: [],
      };
    }
    case "ts-interface-optional-member-added": {
      // The PR #111 `CliRuntimeDeps`: an optional member, which no caller notices, is still a change.
      const path = `src/cli/run-cli-${s}.ts`;
      return {
        files: [
          {
            path,
            status: "modified",
            baseContent: "export interface CliRuntimeDeps {\n  readonly cwd: string;\n}\n",
            headContent:
              "export interface CliRuntimeDeps {\n  readonly cwd: string;\n  createIssueComments?: () => void;\n}\n",
          },
        ],
        exportChanges: [{ path, removed: [], changed: ["CliRuntimeDeps"], added: [] }],
      };
    }
    case "ts-function-moved-to-reexport": {
      // The name stays importable from this file, so it is a change of kind, not a removal.
      const path = `src/api/moved-${s}.ts`;
      return {
        files: [
          {
            path,
            status: "modified",
            baseContent: "export function foo(x: number): number { return x; }\n",
            headContent: 'export { foo } from "./impl.js";\n',
          },
        ],
        exportChanges: [{ path, removed: [], changed: ["foo"], added: [] }],
      };
    }
    case "ts-renamed-exports-same": {
      // Callers import the module by its path, so moving it changes the contract on its own.
      const previousPath = `src/api/index-${s}.ts`;
      const path = `src/api/legacy-${s}.ts`;
      const content = "export function f(a: string): void {}\n";
      return {
        files: [
          {
            path,
            previousPath,
            status: "renamed",
            baseContent: content,
            headContent: content,
          },
        ],
        exportChanges: [{ path, previousPath, removed: [], changed: [], added: [] }],
      };
    }
    case "ts-renamed-export-changed": {
      const previousPath = `src/api/index-${s}.ts`;
      const path = `src/api/legacy-${s}.ts`;
      return {
        files: [
          {
            path,
            previousPath,
            status: "renamed",
            baseContent: "export function f(a: string): void {}\n",
            headContent: "export function f(a: number): void {}\n",
          },
        ],
        exportChanges: [{ path, previousPath, removed: [], changed: ["f"], added: [] }],
      };
    }
    case "ts-renamed-without-content": {
      // GitHub sends no patch for a rename that changes no line, and no snapshot may be at hand.
      const previousPath = `src/api/index-${s}.ts`;
      const path = `src/api/legacy-${s}.ts`;
      return {
        files: [{ path, previousPath, status: "renamed" }],
        exportChanges: [{ path, previousPath, removed: [], changed: [], added: [] }],
      };
    }
  }
}

// The public API paths the driver configures for a plan. "elsewhere" configures a path that differs
// from each scenario file only by a suffix, so matching any configured path is not enough.
function publicApiPathsFor(
  plan: PublicApiPlan,
  files: ReadonlyArray<FileContentPair>,
): ReadonlyArray<string> | undefined {
  switch (plan.surface) {
    case "unset":
      return undefined;
    case "empty":
      return [];
    case "elsewhere":
      return files.map((file) => `${file.path}.bak`);
    case "this-file":
      return files.map((file) => file.path);
    case "previous-path":
      return files.map((file) => file.previousPath ?? file.path);
  }
}

const sortedUtf16 = (names: ReadonlyArray<string>): Array<string> =>
  [...names].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

// The note an internal file's signal carries while risk.public_api_paths is unset; an explicit
// empty list declares that nothing is published, so it carries none.
const UNSET_SURFACE_NOTE =
  "not judged as public API because risk.public_api_paths is not set in .pr-storyboard.yml";

/**
 * The signal each file's change raises. A file whose path or previous path is on the configured
 * surface is the contract, so any change to its exports is a high public-api change, an addition
 * included, and so is a rename alone, since callers import it by its path; a file off it is
 * internal, so an export change there is a low export-change that names no constraint, and a rename
 * alone raises nothing. Whether a change is compatible is never judged here.
 */
function expectedApiSignals(
  changes: ReadonlyArray<ExportChange>,
  surface: PublicApiSurface,
): Array<ExpectedRisk> {
  const onSurface = surface === "this-file" || surface === "previous-path";
  return changes
    .flatMap(({ path, previousPath, removed, changed, added }): Array<ExpectedRisk> => {
      const parts = [
        ...(removed.length > 0 ? [`Removed: ${sortedUtf16(removed).join(", ")}`] : []),
        ...(changed.length > 0 ? [`Changed: ${sortedUtf16(changed).join(", ")}`] : []),
        ...(added.length > 0 ? [`Added: ${sortedUtf16(added).join(", ")}`] : []),
      ];
      if (onSurface) {
        const renamed = previousPath !== undefined ? [`Renamed from ${previousPath}`] : [];
        return [
          {
            kind: "public-api",
            severity: "high",
            title: `Public API changed in ${path}`,
            detail: [...renamed, ...parts].join("; "),
            evidencePaths: [path],
          },
        ];
      }
      if (parts.length === 0) return [];
      return [
        {
          kind: "export-change",
          severity: "low",
          title: `Exports changed in ${path}`,
          detail: [...parts, ...(surface === "unset" ? [UNSET_SURFACE_NOTE] : [])].join("; "),
          evidencePaths: [path],
        },
      ];
    })
    .sort((a, b) => (a.title < b.title ? -1 : a.title > b.title ? 1 : 0));
}

function materializeSingleImplScenario(plan: SingleImplPlan): {
  repoFiles: Array<RepoFileSnapshot>;
  changedFiles: Array<FileContentPair>;
  expected: Array<ExpectedRisk>;
} {
  const s = `V${plan.variant}`;
  switch (plan.kind) {
    case "new-interface-one-impl": {
      const absPath = `src/ports/store_${s}.ts`;
      const implPath = `src/adapters/memory_${s}.ts`;
      const absHead = `export interface CacheStore${s} { get(k: string): string; }\n`;
      const implHead = `import type { CacheStore${s} } from "../ports/store_${s}.js";\nexport class MemoryCache${s} implements CacheStore${s} { get(k: string) { return k; } }\n`;
      const consumerPath = `src/app/use_${s}.ts`;
      const consumerContent = `import { MemoryCache${s} } from "../adapters/memory_${s}.js";\nexport const c = new MemoryCache${s}();\n`;
      return {
        repoFiles: [
          { path: absPath, content: absHead },
          { path: implPath, content: implHead },
          { path: consumerPath, content: consumerContent },
        ],
        changedFiles: [
          { path: absPath, status: "added", headContent: absHead },
          { path: implPath, status: "added", headContent: implHead },
        ],
        expected: [
          {
            kind: "over-engineering",
            severity: "low",
            title: `Single-implementation abstraction "CacheStore${s}" in ${absPath}`,
            detail: `New interface "CacheStore${s}" has only 1 implementation (${implPath}:MemoryCache${s}).`,
            evidencePaths: [absPath],
          },
        ],
      };
    }
    case "new-abstract-class-one-impl": {
      const absPath = `src/core/base_${s}.ts`;
      const implPath = `src/core/impl_${s}.ts`;
      const absHead = `export abstract class BaseRunner${s} { abstract run(): void; }\n`;
      const implHead = `import { BaseRunner${s} } from "./base_${s}.js";\nexport class ConcreteRunner${s} extends BaseRunner${s} { run() {} }\n`;
      const consumerPath = "src/app/main.ts";
      const consumerContent = `import { ConcreteRunner${s} } from "../core/impl_${s}.js";\nexport const r = new ConcreteRunner${s}();\n`;
      return {
        repoFiles: [
          { path: absPath, content: absHead },
          { path: implPath, content: implHead },
          { path: consumerPath, content: consumerContent },
        ],
        changedFiles: [
          { path: absPath, status: "added", headContent: absHead },
          { path: implPath, status: "added", headContent: implHead },
        ],
        expected: [
          {
            kind: "over-engineering",
            severity: "low",
            title: `Single-implementation abstraction "BaseRunner${s}" in ${absPath}`,
            detail: `New abstract-class "BaseRunner${s}" has only 1 implementation (${implPath}:ConcreteRunner${s}).`,
            evidencePaths: [absPath],
          },
        ],
      };
    }
    case "new-interface-two-impls-with-test-fake": {
      const absPath = `src/ports/client_${s}.ts`;
      const prodPath = `src/adapters/http_${s}.ts`;
      const fakePath = `tests/fakes/fake_${s}.test.ts`;
      const absHead = `export interface ApiClient${s} { fetch(): string; }\n`;
      const prodHead = `import type { ApiClient${s} } from "../ports/client_${s}.js";\nexport class HttpClient${s} implements ApiClient${s} { fetch() { return "ok"; } }\n`;
      const fakeHead = `import type { ApiClient${s} } from "../../src/ports/client_${s}.js";\nimport { HttpClient${s} } from "../../src/adapters/http_${s}.js";\nclass FakeClient${s} implements ApiClient${s} { fetch() { return "fake"; } }\nexport const used = [HttpClient${s}, FakeClient${s}];\n`;
      return {
        repoFiles: [
          { path: absPath, content: absHead },
          { path: prodPath, content: prodHead },
          { path: fakePath, content: fakeHead },
        ],
        changedFiles: [
          { path: absPath, status: "added", baseContent: "", headContent: absHead },
          { path: prodPath, status: "added", baseContent: "", headContent: prodHead },
          { path: fakePath, status: "added", baseContent: "", headContent: fakeHead },
        ],
        expected: [],
      };
    }
    case "new-dto-interface-zero-impls": {
      const dtoPath = `src/types/dto_${s}.ts`;
      const consumerPath = `src/api/use_${s}.ts`;
      const dtoHead = `export interface UserDto${s} { id: string; name: string; }\n`;
      const consumerContent = `import type { UserDto${s} } from "../types/dto_${s}.js";\nexport const make = (u: UserDto${s}) => u;\n`;
      return {
        repoFiles: [
          { path: dtoPath, content: dtoHead },
          { path: consumerPath, content: consumerContent },
        ],
        changedFiles: [{ path: dtoPath, status: "added", baseContent: "", headContent: dtoHead }],
        expected: [],
      };
    }
    case "preexisting-interface-one-impl": {
      const absPath = `src/ports/old_${s}.ts`;
      const implPath = `src/adapters/old_impl_${s}.ts`;
      const absContent = `export interface LegacyPort${s} { run(): void; }\n`;
      const implContent = `import type { LegacyPort${s} } from "../ports/old_${s}.js";\nexport class LegacyImpl${s} implements LegacyPort${s} { run() {} }\n`;
      return {
        repoFiles: [
          { path: absPath, content: absContent },
          { path: implPath, content: implContent },
        ],
        changedFiles: [
          {
            path: absPath,
            status: "modified",
            baseContent: absContent,
            headContent: `// comment\n${absContent}`,
          },
        ],
        expected: [],
      };
    }
    case "modified-missing-base-content-ignored": {
      const absPath = `src/ports/nobase_${s}.ts`;
      const implPath = `src/adapters/nobase_impl_${s}.ts`;
      const absContent = `export interface UnknownBasePort${s} { run(): void; }\n`;
      const implContent = `import type { UnknownBasePort${s} } from "../ports/nobase_${s}.js";\nexport class UnknownBaseImpl${s} implements UnknownBasePort${s} { run() {} }\n`;
      return {
        repoFiles: [
          { path: absPath, content: absContent },
          { path: implPath, content: implContent },
        ],
        changedFiles: [
          {
            path: absPath,
            status: "modified",
            headContent: absContent,
          },
        ],
        expected: [],
      };
    }
    case "new-rust-trait-one-impl": {
      const traitPath = `src/store_${s}.rs`;
      const mainPath = "src/main.rs";
      const traitHead = `pub trait Storage${s} { fn get(&self) -> i32; }\npub struct MemStorage${s};\nimpl Storage${s} for MemStorage${s} { fn get(&self) -> i32 { 1 } }\n`;
      const mainContent = `use crate::store_${s}::{Storage${s}, MemStorage${s}};\nfn main() {}\n`;
      return {
        repoFiles: [
          { path: traitPath, content: traitHead },
          { path: mainPath, content: mainContent },
        ],
        changedFiles: [
          { path: traitPath, status: "added", baseContent: "", headContent: traitHead },
        ],
        expected: [
          {
            kind: "over-engineering",
            severity: "low",
            title: `Single-implementation abstraction "Storage${s}" in ${traitPath}`,
            detail: `New trait "Storage${s}" has only 1 implementation (${traitPath}:MemStorage${s}).`,
            evidencePaths: [traitPath],
          },
        ],
      };
    }
    case "empty-repo-snapshot":
      return {
        repoFiles: [],
        changedFiles: [
          {
            path: `src/orphan_${s}.ts`,
            status: "added",
            baseContent: "",
            headContent: `export interface Alone${s} { x(): void; }\nexport class One${s} implements Alone${s} { x() {} }\n`,
          },
        ],
        expected: [],
      };
  }
}

function materializeUnusedExportScenario(plan: UnusedExportPlan): {
  repoFiles: Array<RepoFileSnapshot>;
  changedFiles: Array<FileContentPair>;
  expected: Array<ExpectedRisk>;
} {
  const s = `V${plan.variant}`;
  switch (plan.kind) {
    case "new-export-unused": {
      const filePath = `src/util/dead_${s}.ts`;
      const head = `export function orphanHelper${s}(): number { return 42; }\n`;
      return {
        repoFiles: [
          { path: filePath, content: head },
          { path: "src/app/main.ts", content: "export const app = 1;\n" },
        ],
        changedFiles: [{ path: filePath, status: "added", headContent: head }],
        expected: [
          {
            kind: "over-engineering",
            severity: "low",
            title: `Unused new export in ${filePath}`,
            detail: `Unused exports: orphanHelper${s}`,
            evidencePaths: [filePath],
          },
        ],
      };
    }
    case "partial-named-import-leaves-other-unused": {
      const filePath = `src/util/partial_${s}.ts`;
      const head = [
        'import { z } from "zod";',
        `import { zetaUnused${s} } from "./partial_${s}.js";`,
        `export function zetaUnused${s}(): number { return 1; }`,
        `export function usedFn${s}(): number { return z ? 2 : zetaUnused${s}(); }`,
        `export function alphaUnused${s}(): number { return 3; }`,
      ].join("\n");
      return {
        repoFiles: [
          { path: filePath, content: head },
          {
            path: "src/app/caller.ts",
            content: `import { usedFn${s} } from "../util/partial_${s}.js";\nexport const x = usedFn${s}();\n`,
          },
        ],
        changedFiles: [{ path: filePath, status: "added", baseContent: "", headContent: head }],
        expected: [
          {
            kind: "over-engineering",
            severity: "low",
            title: `Unused new export in ${filePath}`,
            detail: `Unused exports: alphaUnused${s}, zetaUnused${s}`,
            evidencePaths: [filePath],
          },
        ],
      };
    }
    case "side-effect-import-leaves-export-unused": {
      const filePath = `src/util/side_${s}.ts`;
      const head = `export function sideUnused${s}(): number { return 1; }\n`;
      return {
        repoFiles: [
          { path: filePath, content: head },
          {
            path: "src/app/boot.ts",
            content: `import "../util/side_${s}.js";\nimport {} from "../util/side_${s}.js";\nexport const started = true;\n`,
          },
        ],
        changedFiles: [{ path: filePath, status: "added", headContent: head }],
        expected: [
          {
            kind: "over-engineering",
            severity: "low",
            title: `Unused new export in ${filePath}`,
            detail: `Unused exports: sideUnused${s}`,
            evidencePaths: [filePath],
          },
        ],
      };
    }
    case "new-export-used-by-named-import": {
      const filePath = `src/util/live_${s}.ts`;
      const head = `export function activeHelper${s}(): number { return 1; }\n`;
      return {
        repoFiles: [
          { path: filePath, content: head },
          {
            path: "src/app/caller.ts",
            content: `import { activeHelper${s} } from "../util/live_${s}.js";\nexport const x = activeHelper${s}();\n`,
          },
        ],
        changedFiles: [{ path: filePath, status: "added", baseContent: "", headContent: head }],
        expected: [],
      };
    }
    case "new-export-used-by-namespace-import": {
      const filePath = `src/util/ns_${s}.ts`;
      const head = `export function nsHelper${s}(): number { return 1; }\n`;
      return {
        repoFiles: [
          { path: filePath, content: head },
          {
            path: "src/app/caller.ts",
            content: `import * as util from "../util/ns_${s}.js";\nexport const x = util.nsHelper${s}();\n`,
          },
        ],
        changedFiles: [{ path: filePath, status: "added", baseContent: "", headContent: head }],
        expected: [],
      };
    }
    case "new-export-used-by-test-file": {
      const filePath = `src/util/tested_${s}.ts`;
      const head = `export function testedHelper${s}(): number { return 1; }\n`;
      return {
        repoFiles: [
          { path: filePath, content: head },
          {
            path: `src/util/tested_${s}.test.ts`,
            content: `import { testedHelper${s} } from "./tested_${s}.js";\ntestedHelper${s}();\n`,
          },
        ],
        changedFiles: [{ path: filePath, status: "added", baseContent: "", headContent: head }],
        expected: [],
      };
    }
    case "new-export-in-index-barrel-ignored": {
      const filePath = "src/core/index.ts";
      const head = `export function publicEntry${s}(): number { return 1; }\n`;
      return {
        repoFiles: [{ path: filePath, content: head }],
        changedFiles: [{ path: filePath, status: "added", baseContent: "", headContent: head }],
        expected: [],
      };
    }
    case "new-export-in-main-entry-ignored": {
      const filePath = "src/main.ts";
      const head = `export function boot${s}(): void {}\n`;
      return {
        repoFiles: [{ path: filePath, content: head }],
        changedFiles: [{ path: filePath, status: "added", baseContent: "", headContent: head }],
        expected: [],
      };
    }
    case "new-export-in-test-file-ignored": {
      const filePath = `src/util/helper_${s}.test.ts`;
      const head = `export function testOnlyHelper${s}(): number { return 1; }\n`;
      return {
        repoFiles: [{ path: filePath, content: head }],
        changedFiles: [{ path: filePath, status: "added", baseContent: "", headContent: head }],
        expected: [],
      };
    }
    case "preexisting-export-unused-ignored": {
      const filePath = `src/util/old_${s}.ts`;
      const base = `export function oldExport${s}(): number { return 1; }\n`;
      const head = `export function oldExport${s}(): number { return 2; }\n`;
      return {
        repoFiles: [{ path: filePath, content: head }],
        changedFiles: [
          { path: filePath, status: "modified", baseContent: base, headContent: head },
        ],
        expected: [],
      };
    }
    case "modified-missing-base-content-ignored": {
      const filePath = `src/util/nobase_${s}.ts`;
      const head = `export function unknownBaseExport${s}(): number { return 2; }\n`;
      return {
        repoFiles: [{ path: filePath, content: head }],
        changedFiles: [{ path: filePath, status: "modified", headContent: head }],
        expected: [],
      };
    }
    case "go-same-package-used": {
      const filePath = `internal/pkg/new_${s}.go`;
      const head = `package pkg\nfunc Helper${s}() int { return 1 }\n`;
      const siblingPath = `internal/pkg/use_${s}.go`;
      const sibling = `package pkg\nfunc Run() int { return Helper${s}() }\n`;
      return {
        repoFiles: [
          { path: filePath, content: head },
          { path: siblingPath, content: sibling },
        ],
        changedFiles: [{ path: filePath, status: "added", baseContent: "", headContent: head }],
        expected: [],
      };
    }
    case "go-unused-export-ignores-other-dir-and-non-go": {
      const filePath = `internal/pkg/dead_${s}.go`;
      const head = `package pkg\nfunc DeadGo${s}() int { return DeadGo${s}() }\n`;
      return {
        repoFiles: [
          { path: filePath, content: head },
          {
            path: `internal/pkg/other_${s}.go`,
            content: "package pkg\nfunc Other() int { return 0 }\n",
          },
          { path: `internal/pkg/note_${s}.ts`, content: `// DeadGo${s} mentioned in TS file\n` },
          {
            path: `internal/other/ref_${s}.go`,
            content: `package other\nfunc Ref() int { return DeadGo${s}() }\n`,
          },
        ],
        changedFiles: [{ path: filePath, status: "added", baseContent: "", headContent: head }],
        expected: [
          {
            kind: "over-engineering",
            severity: "low",
            title: `Unused new export in ${filePath}`,
            detail: `Unused exports: DeadGo${s}`,
            evidencePaths: [filePath],
          },
        ],
      };
    }
  }
}

// Law CR-1 & CR-2: export change detection, and severity from the configured public API surface.
const PUBLIC_API_CASES: ReadonlyArray<readonly [PublicApiCaseKind, string]> = [
  ["ts-export-added", "detects a TS added export"],
  ["ts-export-removed", "detects a TS removed export"],
  ["ts-export-signature-changed", "detects a TS signature change"],
  ["ts-export-kind-changed", "detects a TS export kind change"],
  ["ts-overload-signature-changed", "detects a TS overloaded function signature change"],
  ["ts-multi-change-sorted-detail", "formats sorted removed, changed, and added symbols in detail"],
  ["ts-head-only-added-file", "handles added file with headContent only"],
  ["ts-base-only-deleted-file", "handles deleted file with baseContent only"],
  [
    "ts-modified-head-only-uses-patch",
    "falls back to patch when modified file has headContent only",
  ],
  [
    "ts-modified-base-only-uses-patch",
    "falls back to patch when modified file has baseContent only",
  ],
  [
    "ts-modified-one-sided-no-patch-skipped",
    "skips modified file with one snapshot side and no patch",
  ],
  ["ts-body-and-comment-only", "ignores TS function body and comment edits"],
  ["ts-private-only-changed", "ignores TS non-exported helper changes"],
  ["python-def-signature-changed", "detects Python public function signature change"],
  ["go-exported-func-added", "detects Go exported function addition"],
  ["rust-fallback-pub-fn-removed", "detects Rust pub fn removal via regex fallback"],
  ["patch-only-export-added", "detects patch-only export addition"],
  ["patch-only-export-removed", "detects patch-only export removal"],
  ["no-content-no-patch", "emits nothing when neither content nor patch is provided"],
  ["ts-star-reexport-added", "tells an added export-star source apart from the others"],
  ["ts-star-reexport-removed", "tells a removed export-star source apart from the others"],
  ["ts-star-reexport-reordered", "ignores reordered export-star lines"],
  ["ts-interface-optional-member-added", "reports an optional interface member as a change"],
  [
    "ts-function-moved-to-reexport",
    "reports a function moved behind a named re-export as a change",
  ],
  ["ts-renamed-exports-same", "raises nothing for an internal rename that keeps its exports"],
  ["ts-renamed-export-changed", "judges a renamed file's export change"],
  [
    "ts-renamed-without-content",
    "raises nothing for an internal rename with neither content nor patch",
  ],
];

oracleProperty({
  id: "public-api-change-detection-and-severity",
  owns: ["src/core/analyze/public-api.ts"],
  law: {
    statement:
      "For every changed source file that is neither a test nor a doc file, detectPublicApiChanges emits public-api with severity high iff its path or previous path matches a configured public API path and its exports changed or it was renamed, and otherwise export-change with severity low iff its exports changed (an export added or removed, or its kind or normalized signature changed, each `export * from` source counting as its own export); detail lists a rename's previous path and the sorted removed, changed, and added exports, and an export-change adds a note while risk.public_api_paths is unset; evidence cites only the changed file.",
    authority: `${AUTHORITY_PUBLIC_API}; ${AUTHORITY_PUBLIC_API_SEVERITY}`,
    limits:
      "Shallow syntactic export extraction without type-checker resolution, so compatibility is never judged; one changed file per history; configured paths are the file's own path, its previous path, or a near miss, and glob matching itself is checked by src/core/analyze/glob.test.ts.",
  },
  histories: {
    arbitrary: publicApiPlanArb,
    runs: 100,
    fixedSeeds: [42],
    states: [
      ...PUBLIC_API_CASES.map(([kind]) => kind),
      "surface-unset",
      "surface-empty",
      "surface-elsewhere",
      "surface-this-file",
      "surface-previous-path",
    ],
    // The case histories pin the surface to unset, the state of a repository that configured
    // nothing; the surface histories pick the case where the surface flips the verdict.
    constructed: [
      ...PUBLIC_API_CASES.map(([kind, name]) => ({
        name,
        enters: [kind],
        build: (base: PublicApiPlan): PublicApiPlan => ({ ...base, kind, surface: "unset" }),
      })),
      {
        name: "notes the unset surface on an internal export change",
        enters: ["ts-star-reexport-added", "surface-unset"],
        build: (base): PublicApiPlan => ({
          ...base,
          kind: "ts-star-reexport-added",
          surface: "unset",
        }),
      },
      {
        name: "keeps a removal off the configured surface low",
        enters: ["ts-export-removed", "surface-elsewhere"],
        build: (base): PublicApiPlan => ({
          ...base,
          kind: "ts-export-removed",
          surface: "elsewhere",
        }),
      },
      {
        name: "raises an addition on the configured surface to high",
        enters: ["ts-export-added", "surface-this-file"],
        build: (base): PublicApiPlan => ({
          ...base,
          kind: "ts-export-added",
          surface: "this-file",
        }),
      },
      {
        name: "omits the note when the configured surface is an explicit empty list",
        enters: ["ts-export-removed", "surface-empty"],
        build: (base): PublicApiPlan => ({ ...base, kind: "ts-export-removed", surface: "empty" }),
      },
      {
        name: "raises a surface file renamed away with its exports kept to high",
        enters: ["ts-renamed-exports-same", "surface-previous-path"],
        build: (base): PublicApiPlan => ({
          ...base,
          kind: "ts-renamed-exports-same",
          surface: "previous-path",
        }),
      },
      {
        name: "raises a file renamed onto the surface with its exports kept to high",
        enters: ["ts-renamed-exports-same", "surface-this-file"],
        build: (base): PublicApiPlan => ({
          ...base,
          kind: "ts-renamed-exports-same",
          surface: "this-file",
        }),
      },
      {
        name: "raises a surface file renamed away with neither content nor patch to high",
        enters: ["ts-renamed-without-content", "surface-previous-path"],
        build: (base): PublicApiPlan => ({
          ...base,
          kind: "ts-renamed-without-content",
          surface: "previous-path",
        }),
      },
      {
        name: "raises a surface file renamed away with an export change to high",
        enters: ["ts-renamed-export-changed", "surface-previous-path"],
        build: (base): PublicApiPlan => ({
          ...base,
          kind: "ts-renamed-export-changed",
          surface: "previous-path",
        }),
      },
    ],
  },
  model: (plan) =>
    expectedApiSignals(materializePublicApiScenario(plan).exportChanges, plan.surface),
  // A surface state counts only where a file's exports changed, since only then can it matter.
  reached: (plan) => [
    plan.kind,
    ...(materializePublicApiScenario(plan).exportChanges.length > 0
      ? [`surface-${plan.surface}`]
      : []),
  ],
  driver: (plan, observe) => {
    const scenario = materializePublicApiScenario(plan);
    const knownPaths = new Set(scenario.files.map((f) => f.path));
    try {
      const risks = detectPublicApiChanges(
        scenario.files,
        parser,
        publicApiPathsFor(plan, scenario.files),
      );
      const allEvidenceKnown = risks.every(
        (r) => r.evidence.length > 0 && r.evidence.every((e) => knownPaths.has(e.path)),
      );
      observe("apiRisks", { signatures: toRiskSignatures(risks), allEvidenceKnown });
    } catch (error) {
      observe("threw", error instanceof Error ? `${error.name}: ${error.message}` : String(error));
    }
  },
  check: (_plan, observations, expected) => {
    const obs = getObs(observations, "apiRisks", "public-api-change-detection-and-severity");
    if (!obs.ok) return obs.result;
    const actual = obs.value as { signatures: Array<ExpectedRisk>; allEvidenceKnown: boolean };
    if (!actual.allEvidenceKnown) {
      return violation(
        "apiRisks",
        "export signal cited unknown or missing evidence path",
        "public-api-change-detection-and-severity",
        { actual, expected },
      );
    }
    return (
      differs(
        "apiRisks",
        "public-api-change-detection-and-severity",
        actual.signatures,
        expected,
        "export signals differed from model",
      ) ?? pass
    );
  },
  calibrations: [
    {
      name: "rejects false positive on body-only edit",
      law: "public-api-change-detection-and-severity",
      history: { constructed: "ignores TS function body and comment edits" },
      driver: (plan, observe) => {
        const path = `src/api/body-v${plan.variant}.ts`;
        observe("apiRisks", {
          signatures: [
            {
              kind: "export-change",
              severity: "low",
              title: `Exports changed in ${path}`,
              detail: `Changed: compute; ${UNSET_SURFACE_NOTE}`,
              evidencePaths: [path],
            },
          ],
          allEvidenceKnown: true,
        });
      },
    },
    {
      name: "rejects a high breaking change for a compatible change to an internal file",
      law: "public-api-change-detection-and-severity",
      history: { constructed: "reports an optional interface member as a change" },
      driver: (plan, observe) => {
        const path = `src/cli/run-cli-v${plan.variant}.ts`;
        observe("apiRisks", {
          signatures: [
            {
              kind: "public-api",
              severity: "high",
              title: `Public API breaking change in ${path}`,
              detail: "Changed: CliRuntimeDeps",
              evidencePaths: [path],
            },
          ],
          allEvidenceKnown: true,
        });
      },
    },
    {
      name: "rejects one shared name for every export-star line",
      law: "public-api-change-detection-and-severity",
      history: { constructed: "tells an added export-star source apart from the others" },
      driver: (plan, observe) => {
        const path = `src/core/index-v${plan.variant}.ts`;
        observe("apiRisks", {
          signatures: [
            {
              kind: "export-change",
              severity: "low",
              title: `Exports changed in ${path}`,
              detail: `Changed: *; ${UNSET_SURFACE_NOTE}`,
              evidencePaths: [path],
            },
          ],
          allEvidenceKnown: true,
        });
      },
    },
    {
      name: "rejects a low export change for a file on the configured surface",
      law: "public-api-change-detection-and-severity",
      history: { constructed: "raises an addition on the configured surface to high" },
      driver: (plan, observe) => {
        const path = `src/api/add-v${plan.variant}.ts`;
        observe("apiRisks", {
          signatures: [
            {
              kind: "export-change",
              severity: "low",
              title: `Exports changed in ${path}`,
              detail: "Added: added",
              evidencePaths: [path],
            },
          ],
          allEvidenceKnown: true,
        });
      },
    },
    {
      name: "rejects the unset-surface note once public API paths are configured",
      law: "public-api-change-detection-and-severity",
      history: { constructed: "keeps a removal off the configured surface low" },
      driver: (plan, observe) => {
        const path = `src/api/rem-v${plan.variant}.ts`;
        observe("apiRisks", {
          signatures: [
            {
              kind: "export-change",
              severity: "low",
              title: `Exports changed in ${path}`,
              detail: `Removed: legacy; ${UNSET_SURFACE_NOTE}`,
              evidencePaths: [path],
            },
          ],
          allEvidenceKnown: true,
        });
      },
    },
    {
      name: "rejects the unset-surface note for an explicit empty list",
      law: "public-api-change-detection-and-severity",
      history: {
        constructed: "omits the note when the configured surface is an explicit empty list",
      },
      driver: (plan, observe) => {
        const path = `src/api/rem-v${plan.variant}.ts`;
        observe("apiRisks", {
          signatures: [
            {
              kind: "export-change",
              severity: "low",
              title: `Exports changed in ${path}`,
              detail: `Removed: legacy; ${UNSET_SURFACE_NOTE}`,
              evidencePaths: [path],
            },
          ],
          allEvidenceKnown: true,
        });
      },
    },
    {
      name: "rejects silence when the declared surface file is renamed away",
      law: "public-api-change-detection-and-severity",
      history: { constructed: "raises a surface file renamed away with its exports kept to high" },
      driver: (_plan, observe) => {
        observe("apiRisks", { signatures: [], allEvidenceKnown: true });
      },
    },
  ],
});

// Law CR-3: Single-implementation newly added abstraction detection.
oracleProperty({
  id: "over-engineering-single-implementation-abstraction",
  owns: ["src/core/analyze/over-engineering.ts"],
  law: {
    statement:
      "For every repository snapshot and PR, detectOverEngineeringSignals emits an over-engineering signal for a newly added abstraction iff it did not exist in base and has strictly 1 implementation across the repository snapshot (including tests).",
    authority: AUTHORITY_SINGLE_IMPL,
    limits: "Tracks explicit implements/extends/impl declarations in the repository snapshot.",
  },
  histories: {
    arbitrary: singleImplPlanArb,
    runs: 60,
    fixedSeeds: [42],
    states: [
      "new-interface-one-impl",
      "new-abstract-class-one-impl",
      "new-interface-two-impls-with-test-fake",
      "new-dto-interface-zero-impls",
      "preexisting-interface-one-impl",
      "modified-missing-base-content-ignored",
      "new-rust-trait-one-impl",
      "empty-repo-snapshot",
    ],
    constructed: [
      {
        name: "flags newly added TS interface with 1 implementation",
        enters: ["new-interface-one-impl"],
        build: (base): SingleImplPlan => ({ ...base, kind: "new-interface-one-impl" }),
      },
      {
        name: "flags newly added TS abstract class with 1 subclass",
        enters: ["new-abstract-class-one-impl"],
        build: (base): SingleImplPlan => ({ ...base, kind: "new-abstract-class-one-impl" }),
      },
      {
        name: "does not flag port interface implemented by prod adapter and test fake",
        enters: ["new-interface-two-impls-with-test-fake"],
        build: (base): SingleImplPlan => ({
          ...base,
          kind: "new-interface-two-impls-with-test-fake",
        }),
      },
      {
        name: "does not flag plain DTO interface with 0 implementations",
        enters: ["new-dto-interface-zero-impls"],
        build: (base): SingleImplPlan => ({ ...base, kind: "new-dto-interface-zero-impls" }),
      },
      {
        name: "does not flag pre-existing abstraction",
        enters: ["preexisting-interface-one-impl"],
        build: (base): SingleImplPlan => ({ ...base, kind: "preexisting-interface-one-impl" }),
      },
      {
        name: "does not flag modified file abstraction when baseContent is missing",
        enters: ["modified-missing-base-content-ignored"],
        build: (base): SingleImplPlan => ({
          ...base,
          kind: "modified-missing-base-content-ignored",
        }),
      },
      {
        name: "flags newly added Rust trait with 1 impl via regex fallback",
        enters: ["new-rust-trait-one-impl"],
        build: (base): SingleImplPlan => ({ ...base, kind: "new-rust-trait-one-impl" }),
      },
      {
        name: "skips over-engineering when repository snapshot is empty",
        enters: ["empty-repo-snapshot"],
        build: (base): SingleImplPlan => ({ ...base, kind: "empty-repo-snapshot" }),
      },
    ],
  },
  model: (plan) => materializeSingleImplScenario(plan).expected,
  reached: (plan) => [plan.kind],
  driver: (plan, observe) => {
    const scenario = materializeSingleImplScenario(plan);
    try {
      const risks = detectOverEngineeringSignals(scenario.repoFiles, scenario.changedFiles, parser);
      observe("singleImplRisks", toRiskSignatures(risks));
    } catch (error) {
      observe("threw", error instanceof Error ? `${error.name}: ${error.message}` : String(error));
    }
  },
  check: (_plan, observations, expected) => {
    const obs = getObs(
      observations,
      "singleImplRisks",
      "over-engineering-single-implementation-abstraction",
    );
    if (!obs.ok) return obs.result;
    return (
      differs(
        "singleImplRisks",
        "over-engineering-single-implementation-abstraction",
        obs.value,
        expected,
        "single-implementation abstraction risk signals differed from model",
      ) ?? pass
    );
  },
  calibrations: [
    {
      name: "rejects flagging port interface that has both prod adapter and test fake",
      law: "over-engineering-single-implementation-abstraction",
      history: {
        constructed: "does not flag port interface implemented by prod adapter and test fake",
      },
      driver: (_plan, observe) => {
        observe("singleImplRisks", [
          {
            kind: "over-engineering",
            severity: "low",
            title: 'Single-implementation abstraction "ApiClientV1" in src/ports/client_V1.ts',
            detail: 'New interface "ApiClientV1" has only 1 implementation.',
            evidencePaths: ["src/ports/client_V1.ts"],
          },
        ]);
      },
    },
  ],
});

// Law CR-4: Unused newly added export detection.
oracleProperty({
  id: "over-engineering-unused-new-export",
  owns: ["src/core/analyze/over-engineering.ts"],
  law: {
    statement:
      "For every repository snapshot and PR, detectOverEngineeringSignals emits an over-engineering signal for a newly added export in a non-test, non-entrypoint file iff no other file in the repository snapshot imports or references it.",
    authority: AUTHORITY_UNUSED_EXPORT,
    limits:
      "Tracks static imports (named and namespace) and same-package Go identifier references.",
  },
  histories: {
    arbitrary: unusedExportPlanArb,
    runs: 60,
    fixedSeeds: [42],
    states: [
      "new-export-unused",
      "partial-named-import-leaves-other-unused",
      "side-effect-import-leaves-export-unused",
      "new-export-used-by-named-import",
      "new-export-used-by-namespace-import",
      "new-export-used-by-test-file",
      "new-export-in-index-barrel-ignored",
      "new-export-in-main-entry-ignored",
      "new-export-in-test-file-ignored",
      "preexisting-export-unused-ignored",
      "modified-missing-base-content-ignored",
      "go-same-package-used",
      "go-unused-export-ignores-other-dir-and-non-go",
    ],
    constructed: [
      {
        name: "flags newly added export with zero importers",
        enters: ["new-export-unused"],
        build: (base): UnusedExportPlan => ({ ...base, kind: "new-export-unused" }),
      },
      {
        name: "flags remaining unused exports when only one symbol is imported by name",
        enters: ["partial-named-import-leaves-other-unused"],
        build: (base): UnusedExportPlan => ({
          ...base,
          kind: "partial-named-import-leaves-other-unused",
        }),
      },
      {
        name: "flags unused export when another file only performs a side-effect or empty import",
        enters: ["side-effect-import-leaves-export-unused"],
        build: (base): UnusedExportPlan => ({
          ...base,
          kind: "side-effect-import-leaves-export-unused",
        }),
      },
      {
        name: "does not flag export imported by name",
        enters: ["new-export-used-by-named-import"],
        build: (base): UnusedExportPlan => ({ ...base, kind: "new-export-used-by-named-import" }),
      },
      {
        name: "does not flag export imported via namespace import",
        enters: ["new-export-used-by-namespace-import"],
        build: (base): UnusedExportPlan => ({
          ...base,
          kind: "new-export-used-by-namespace-import",
        }),
      },
      {
        name: "does not flag export imported by a test file",
        enters: ["new-export-used-by-test-file"],
        build: (base): UnusedExportPlan => ({ ...base, kind: "new-export-used-by-test-file" }),
      },
      {
        name: "does not flag barrel index.ts exports",
        enters: ["new-export-in-index-barrel-ignored"],
        build: (base): UnusedExportPlan => ({
          ...base,
          kind: "new-export-in-index-barrel-ignored",
        }),
      },
      {
        name: "does not flag main.ts entrypoint exports",
        enters: ["new-export-in-main-entry-ignored"],
        build: (base): UnusedExportPlan => ({ ...base, kind: "new-export-in-main-entry-ignored" }),
      },
      {
        name: "does not flag exports defined inside test files",
        enters: ["new-export-in-test-file-ignored"],
        build: (base): UnusedExportPlan => ({ ...base, kind: "new-export-in-test-file-ignored" }),
      },
      {
        name: "does not flag pre-existing unused exports",
        enters: ["preexisting-export-unused-ignored"],
        build: (base): UnusedExportPlan => ({ ...base, kind: "preexisting-export-unused-ignored" }),
      },
      {
        name: "does not flag modified file export when baseContent is missing",
        enters: ["modified-missing-base-content-ignored"],
        build: (base): UnusedExportPlan => ({
          ...base,
          kind: "modified-missing-base-content-ignored",
        }),
      },
      {
        name: "does not flag Go exported symbol referenced in sibling package file",
        enters: ["go-same-package-used"],
        build: (base): UnusedExportPlan => ({ ...base, kind: "go-same-package-used" }),
      },
      {
        name: "flags unused Go export even when mentioned in other directory or non-Go file",
        enters: ["go-unused-export-ignores-other-dir-and-non-go"],
        build: (base): UnusedExportPlan => ({
          ...base,
          kind: "go-unused-export-ignores-other-dir-and-non-go",
        }),
      },
    ],
  },
  model: (plan) => materializeUnusedExportScenario(plan).expected,
  reached: (plan) => [plan.kind],
  driver: (plan, observe) => {
    const scenario = materializeUnusedExportScenario(plan);
    try {
      const risks = detectOverEngineeringSignals(scenario.repoFiles, scenario.changedFiles, parser);
      observe("unusedExportRisks", toRiskSignatures(risks));
    } catch (error) {
      observe("threw", error instanceof Error ? `${error.name}: ${error.message}` : String(error));
    }
  },
  check: (_plan, observations, expected) => {
    const obs = getObs(observations, "unusedExportRisks", "over-engineering-unused-new-export");
    if (!obs.ok) return obs.result;
    return (
      differs(
        "unusedExportRisks",
        "over-engineering-unused-new-export",
        obs.value,
        expected,
        "unused-export over-engineering signals differed from model",
      ) ?? pass
    );
  },
  calibrations: [
    {
      name: "rejects flagging barrel index.ts export as unused",
      law: "over-engineering-unused-new-export",
      history: { constructed: "does not flag barrel index.ts exports" },
      driver: (_plan, observe) => {
        observe("unusedExportRisks", [
          {
            kind: "over-engineering",
            severity: "low",
            title: "Unused new export in src/core/index.ts",
            detail: "Unused exports: publicEntryV1",
            evidencePaths: ["src/core/index.ts"],
          },
        ]);
      },
    },
  ],
});

// Law CR-5: Determinism, permutation invariance, UTF-16 sorting, and no-throw on malformed input.
oracleProperty({
  id: "code-risks-deterministic-order-independent-no-throw",
  owns: ["src/core/analyze/public-api.ts", "src/core/analyze/over-engineering.ts"],
  law: {
    statement:
      "For every input (including syntactically broken files), detectPublicApiChanges and detectOverEngineeringSignals never throw and produce identical UTF-16 sorted risk signals regardless of input file order.",
    authority: AUTHORITY_DETERMINISM,
    limits: "Tests reverse and rotate permutations with optional malformed syntax files.",
  },
  histories: {
    arbitrary: determinismPlanArb,
    runs: 60,
    fixedSeeds: [42],
    states: ["perm-reverse", "perm-rotate", "with-malformed"],
    constructed: [
      {
        name: "reversing inputs preserves public-api and over-engineering signals",
        enters: ["perm-reverse"],
        build: (base): DeterminismPlan => ({
          ...base,
          permutation: "reverse",
          includeMalformed: false,
        }),
      },
      {
        name: "rotating inputs preserves public-api and over-engineering signals",
        enters: ["perm-rotate"],
        build: (base): DeterminismPlan => ({
          ...base,
          permutation: "rotate",
          includeMalformed: false,
        }),
      },
      {
        name: "malformed syntax files never throw and remain order-independent",
        enters: ["with-malformed"],
        build: (base): DeterminismPlan => ({ ...base, includeMalformed: true }),
      },
    ],
  },
  model: () => ({ deterministic: true, orderIndependent: true }),
  reached: (plan) => [
    `perm-${plan.permutation}`,
    ...(plan.includeMalformed ? ["with-malformed"] : []),
  ],
  driver: (plan, observe) => {
    const apiScenario = materializePublicApiScenario({ kind: plan.apiKind, variant: 1 });
    const unusedScenario = materializeUnusedExportScenario({ kind: plan.unusedKind, variant: 2 });
    const extraPair: FileContentPair = {
      path: "src/api/z_extra.ts",
      status: "modified",
      baseContent: "export function zOld(): void {}\n",
      headContent: "export function zNew(): void {}\n",
    };
    const malformedPair: FileContentPair = {
      path: "src/broken/bad.ts",
      status: "added",
      baseContent: "",
      headContent: "export function ((( { broken ??? ;;;",
    };

    const changedFiles: Array<FileContentPair> = [
      ...apiScenario.files,
      ...unusedScenario.changedFiles,
      extraPair,
      ...(plan.includeMalformed ? [malformedPair] : []),
    ];
    const repoFiles: Array<RepoFileSnapshot> = [
      ...unusedScenario.repoFiles,
      { path: extraPair.path, content: extraPair.headContent ?? "" },
      ...(plan.includeMalformed
        ? [{ path: malformedPair.path, content: malformedPair.headContent ?? "" }]
        : []),
    ];

    const perm = <T>(items: ReadonlyArray<T>): Array<T> =>
      plan.permutation === "reverse"
        ? [...items].reverse()
        : items.length <= 1
          ? [...items]
          : [...items.slice(1), items[0] as T];

    try {
      const apiFirst = detectPublicApiChanges(changedFiles, parser);
      const apiSecond = detectPublicApiChanges(changedFiles, parser);
      const apiPerm = detectPublicApiChanges(perm(changedFiles), parser);

      const oeFirst = detectOverEngineeringSignals(repoFiles, changedFiles, parser);
      const oeSecond = detectOverEngineeringSignals(repoFiles, changedFiles, parser);
      const oePerm = detectOverEngineeringSignals(perm(repoFiles), perm(changedFiles), parser);

      const isSorted = (list: ReadonlyArray<FactRiskSignal>) =>
        list.every((r, idx) => idx === 0 || (list[idx - 1]?.title ?? "") <= r.title);

      observe("comparison", {
        apiFirst,
        apiSecond,
        apiPerm,
        oeFirst,
        oeSecond,
        oePerm,
        sorted: isSorted(apiFirst) && isSorted(oeFirst),
      });
    } catch (error) {
      observe("threw", error instanceof Error ? `${error.name}: ${error.message}` : String(error));
    }
  },
  check: (_plan, observations) => {
    const obs = getObs(
      observations,
      "comparison",
      "code-risks-deterministic-order-independent-no-throw",
    );
    if (!obs.ok) return obs.result;
    const actual = obs.value as {
      apiFirst: Array<FactRiskSignal>;
      apiSecond: Array<FactRiskSignal>;
      apiPerm: Array<FactRiskSignal>;
      oeFirst: Array<FactRiskSignal>;
      oeSecond: Array<FactRiskSignal>;
      oePerm: Array<FactRiskSignal>;
      sorted: boolean;
    };
    if (!actual.sorted) {
      return violation(
        "comparison",
        "code risk signals were not sorted in UTF-16 code-unit order",
        "code-risks-deterministic-order-independent-no-throw",
        { actual, expected: "UTF-16 sorted risk titles" },
      );
    }
    const apiRepeat = differs(
      "comparison",
      "code-risks-deterministic-order-independent-no-throw",
      actual.apiSecond,
      actual.apiFirst,
      "repeated detectPublicApiChanges calls differed",
    );
    if (apiRepeat !== undefined) return apiRepeat;
    const apiPermDiff = differs(
      "comparison",
      "code-risks-deterministic-order-independent-no-throw",
      actual.apiPerm,
      actual.apiFirst,
      "permuting inputs changed detectPublicApiChanges output",
    );
    if (apiPermDiff !== undefined) return apiPermDiff;
    const oeRepeat = differs(
      "comparison",
      "code-risks-deterministic-order-independent-no-throw",
      actual.oeSecond,
      actual.oeFirst,
      "repeated detectOverEngineeringSignals calls differed",
    );
    if (oeRepeat !== undefined) return oeRepeat;
    return (
      differs(
        "comparison",
        "code-risks-deterministic-order-independent-no-throw",
        actual.oePerm,
        actual.oeFirst,
        "permuting inputs changed detectOverEngineeringSignals output",
      ) ?? pass
    );
  },
  calibrations: [
    {
      name: "rejects order-dependent over-engineering signals",
      law: "code-risks-deterministic-order-independent-no-throw",
      history: {
        constructed: "reversing inputs preserves public-api and over-engineering signals",
      },
      driver: (_plan, observe) => {
        observe("comparison", {
          apiFirst: [],
          apiSecond: [],
          apiPerm: [],
          oeFirst: [
            { kind: "over-engineering", severity: "low", title: "A", evidence: [{ path: "a.ts" }] },
          ],
          oeSecond: [
            { kind: "over-engineering", severity: "low", title: "A", evidence: [{ path: "a.ts" }] },
          ],
          oePerm: [
            { kind: "over-engineering", severity: "low", title: "B", evidence: [{ path: "b.ts" }] },
          ],
          sorted: true,
        });
      },
    },
  ],
});
