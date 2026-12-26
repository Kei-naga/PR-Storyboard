/**
 * This oracle owns `analyzePr`'s promise of deterministic noise classification, diff line-range
 * extraction, risk signal detection, and order-independent statistics, checked on the `Facts`
 * document returned by `analyzePr(pr, options)`. It owns `src/core/analyze/analyze-pr.ts`.
 *
 * ```ts
 * analyzePr(prWithLockfileAndCode, { config })
 * // → Facts: package-lock.json is "noise" by the built-in rule "package-lock.json", code is "included"
 *
 * analyzePr(prWithGitattributesNegation, { gitattributes: "*.pb.go linguist-generated\n*.pb.go -linguist-generated" })
 * // → Facts: last matching .gitattributes rule wins, so foo.pb.go stays "included"
 *
 * analyzePr(prWithAddedSecretAndMigration)
 * // → Facts.risks includes "secret-suspect" (without leaking the raw secret value) and "db-migration"
 *
 * analyzePr(prWithPermutedFiles)
 * // → same stats, per-file classification/ranges, and risk signal set regardless of pr.files order
 * ```
 *
 * A naive analyzer either counts lockfile churn toward truncation limits (falsely degrading normal
 * PRs into facts-only boards), ignores `.gitattributes` negation (`-linguist-generated`), leaks
 * matched secret literals into board output, or emits order-dependent risks when `pr.files` arrives
 * in a different order.
 *
 * Four mechanisms govern `analyzePr`: file classification (`.behavvy.yml` `ignore`,
 * `.gitattributes` `linguist-generated`/`linguist-vendored` with last-match negation, built-in
 * lockfile/snapshot/mock/fixture/generated-path rules, and comment-line generated-code patch
 * markers within the first 5 lines of the new file, or of the old file when it is deleted), unified
 * diff hunk parsing
 * (`@@ ... +start[,count] @@` for `count > 0`), deterministic risk detectors (dependencies,
 * migrations, config/env from `.env` files or from patches of files that are
 * neither tests nor docs, CI/deploy, auth/permission, test deletion, test insufficiency at >= 50
 * included code lines with no test-code file changed, and added-line secrets), and
 * order-independent stats and risk sorting. How a file's role (test, doc, data, code) shapes these
 * signals is owned by risk-file-roles.oracle.test.ts; the histories here never contradict it.
 *
 * For every valid `PrData` and config, `analyzePr(pr, options)` returns a `Facts` object where
 * every file in `pr.files` appears once, `stats.totalFiles === files.length`,
 * `stats.includedFiles + stats.excludedFiles === stats.totalFiles`, every `"noise"` file has an
 * `exclusion` naming its source, every `"included"` file has no `exclusion`, and
 * `stats.truncated` is true iff included changed lines exceed `limits.maxChangedLines`
 * (docs/CONCEPT.md §3.3 and §5.3; docs/adr/0003-untrusted-ai-output.md;
 * docs/adr/0005-deterministic-shallow-analysis.md; Decision by Kei-naga (GitHub Kei-naga),
 * 2026-12-11).
 *
 * For every file in `pr.files` that no negated `ignore` rule matches, `analyzePr` classifies it as
 * `"noise"`, with the glob that decided and its source as the `exclusion`, iff it matches
 * `.behavvy.yml` `ignore`, an active `.gitattributes`
 * `linguist-generated`/`linguist-vendored` rule (last match wins, honoring `-attr`/`=false`), a
 * built-in lockfile (including Dart's `pubspec.lock`)/snapshot/mock (including Dart's
 * `*.mocks.dart`)/fixture/generated-path (including Dart's `*.g.dart`, `*.freezed.dart`,
 * `*.gr.dart`, and `*.gen.dart`) rule, or a generated-code patch marker (including Dart's
 * `GENERATED CODE - DO NOT MODIFY BY HAND`) in a comment line (`//`, `#`, `/*`, `*`, `--`,
 * `<!--`) within the first 5 lines of the new file, or of the old file when the file is deleted;
 * otherwise `"included"`. A `vendor/`, `dist/`, or `generated/` directory alone decides nothing,
 * since some repositories keep hand-written code there. A deleted generated file that counts as included raises risks nobody can act on,
 * such as a high `test-deletion` for a generated mock
 * (docs/adr/0005-deterministic-shallow-analysis.md; Decision by Kei-naga (GitHub Kei-naga),
 * 2026-12-12; issue #84; Decision by Kei-naga (GitHub Kei-naga), 2026-12-22; issue #33; Decision
 * by Kei-naga (GitHub Kei-naga), 2026-12-25; docs/adr/0045-ignore-and-tests-lists.md; issue #187;
 * Decision by Kei-naga (GitHub Kei-naga), 2026-12-26). How `ignore` rules combine is owned by
 * file-handling.oracle.test.ts.
 *
 * For every file in `pr.files`, `changedLineRanges` contains one closed interval `{ start, end }`
 * (`1 <= start <= end`) per unified diff hunk in `file.patch` with `newCount > 0`, and is empty
 * when `patch` is absent or contains only pure deletions (`newCount === 0`)
 * (docs/adr/0003-untrusted-ai-output.md; Decision by Kei-naga (GitHub Kei-naga), 2026-12-11).
 *
 * For every `PrData` and config, `analyzePr` emits the exact deterministic risk signals matching
 * changed files and patches (`dependency-new`, `dependency-major`, `db-migration`, `config-env`
 * from `.env` files or from added environment references in files that are
 * neither tests nor docs, `ci-deploy`,
 * `auth-permission` including `risk.authPaths`, `test-deletion`, `test-insufficient`,
 * `secret-suspect`), citing only files in `pr.files` and never leaking matched secret values into
 * any value of a signal (docs/adr/0005-deterministic-shallow-analysis.md; Decision by Kei-naga
 * (GitHub Kei-naga), 2026-12-12). The verification-change kinds (`test-disabled`,
 * `assertion-removed`, `expectation-changed`, `snapshot-bulk-update`, `check-suppressed`) are
 * owned by verification-changes.oracle.test.ts; these histories raise none of them.
 *
 * For every `PrData` and config, `analyzePr` is deterministic across repeated calls, and permuting
 * `pr.files` preserves each file's classification, `exclusion`, `changedLineRanges`, `stats`,
 * and the emitted risk signal set (docs/adr/0010-test-strategy.md; Decision by Kei-naga (GitHub
 * Kei-naga), 2026-12-11).
 *
 * The model predicts expected classifications, hunk ranges, stats, truncation flags, and risk
 * signal sets directly from pure scenario descriptors without calling `analyzePr` or its internal
 * detectors. Constructed histories target every noise rule, `.gitattributes` negation, exact hunk
 * and threshold boundaries (49 vs 50 lines for `test-insufficient`, `maxChangedLines` vs `+1` for
 * `truncated`), every risk detector, removed-line non-triggers, and file permutations.
 *
 * Limits: Single-PR deterministic analysis without tree-sitter dependency graphs or public API
 * extraction (covered by follow-up issue #13). Line numbers up to 1000 and up to 8 files per PR.
 */

import { differs, type Observation, oracleProperty, pass, violation } from "@tanstack/oracles";
import fc from "fast-check";
import {
  type AnalyzePrOptions,
  analyzePr,
  type StoryboardConfig,
} from "../../src/core/analyze/index.js";
import type {
  Exclusion,
  FactFile,
  Facts,
  PrData,
  PrFile,
  PullRequestData,
} from "../../src/core/schemas/index.js";

const AUTHORITY_STATS =
  "docs/CONCEPT.md §3.3 and §5.3; docs/adr/0003-untrusted-ai-output.md; docs/adr/0005-deterministic-shallow-analysis.md; Decision by Kei-naga (GitHub Kei-naga), 2026-12-11: Facts preserves every file with consistent stats, noise exclusion reasons, and truncation based on included changed lines exceeding maxChangedLines; docs/adr/0045-ignore-and-tests-lists.md; issue #187; Decision by Kei-naga (GitHub Kei-naga), 2026-12-26: an excluded file carries the rule that decided and its source";
const AUTHORITY_NOISE =
  "docs/adr/0005-deterministic-shallow-analysis.md; Decision by Kei-naga (GitHub Kei-naga), 2026-12-12: noise classification applies config noise.extra, .gitattributes linguist-generated/vendored (last match wins with negation), built-in path/lockfile rules, and comment-line generated patch markers (//, #, /*, *, --, <!--) within the first 5 lines of the new file; issue #84; Decision by Kei-naga (GitHub Kei-naga), 2026-12-22: *.mocks.dart is a mock, and a deleted file is judged by the marker within the first 5 lines of the old file (removed patch lines); issue #33; Decision by Kei-naga (GitHub Kei-naga), 2026-12-25: pubspec.lock is a lockfile; *.g.dart, *.freezed.dart, *.gr.dart, and *.gen.dart are generated paths; and GENERATED CODE - DO NOT MODIFY BY HAND is a generated-code marker, in deleted files too; docs/adr/0045-ignore-and-tests-lists.md; issue #187; Decision by Kei-naga (GitHub Kei-naga), 2026-12-26: the ignore list replaces noise.extra, an excluded file carries the rule that decided and its source, and a vendor/, dist/, or generated/ directory is no built-in rule";
const AUTHORITY_RANGES =
  "docs/adr/0003-untrusted-ai-output.md; Decision by Kei-naga (GitHub Kei-naga), 2026-12-11: changedLineRanges extracts [newStart, newStart + newCount - 1] for each unified diff hunk with newCount > 0";
const AUTHORITY_RISKS =
  "docs/adr/0005-deterministic-shallow-analysis.md; Decision by Kei-naga (GitHub Kei-naga), 2026-12-12: deterministic risk detectors cover dependencies (package.json + non-JS manifests), db-migration, config-env (.env files for all files; env-var patch references only for files that are neither tests nor docs, per issue #32; a config/ directory alone never raises it, per issue #84 and the Decision by Kei-naga (GitHub Kei-naga), 2026-12-22), ci-deploy, auth-permission, test-deletion, test-insufficient (>=50 included code lines and no test-code file changed, per issue #32), and secret-suspect without leaking secret values; issue #172; Decision by Kei-naga (GitHub Kei-naga), 2026-12-26: a signal carries values, not sentences, and none of them holds a matched secret";
const AUTHORITY_DETERMINISM =
  "docs/adr/0010-test-strategy.md; Decision by Kei-naga (GitHub Kei-naga), 2026-12-11: analyzePr is deterministic and invariant to pr.files permutation";

const DEFAULT_LIMIT = 20_000;
const TEST_INSUFFICIENT_THRESHOLD = 50;

// Synthetic test tokens constructed at runtime so secret-like test strings are clearly test-only.
const SYNTHETIC_AWS_KEY = `${"AKIA"}${"1234567890ABCDEF"}`;
const SYNTHETIC_GH_TOKEN = `${"ghp_"}${"a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8"}`;
const SYNTHETIC_PEM_HEADER = `${"-----BEGIN RSA "}${"PRIVATE KEY-----"}`;
const SYNTHETIC_GENERIC_SECRET = `${"superSecretValue"}${"1234567890"}`;

type NoiseCaseKind =
  | "regular-code"
  | "lockfile"
  | "snapshot"
  | "mock"
  | "fixture"
  | "generated-path"
  | "directory-near-miss"
  | "generated-marker-do-not-edit"
  | "generated-marker-at-generated"
  | "generated-marker-hash-comment"
  | "generated-marker-block-comment-open"
  | "generated-marker-sql-comment"
  | "generated-marker-html-comment"
  | "generated-marker-header-line-5"
  | "generated-marker-non-comment-code"
  | "generated-marker-trailing-comment-after-code"
  | "generated-marker-late-line-ignored"
  | "generated-marker-removed-only"
  | "mock-dart"
  | "lockfile-dart"
  | "generated-path-dart-g"
  | "generated-path-dart-freezed"
  | "generated-path-dart-gr"
  | "generated-path-dart-gen"
  | "handwritten-dart-near-miss"
  | "generated-marker-dart"
  | "generated-marker-dart-deleted"
  | "generated-marker-dart-code-line"
  | "generated-marker-deleted-file"
  | "generated-marker-deleted-late-line"
  | "generated-marker-deleted-code-line"
  | "generated-marker-diff-header-only"
  | "gitattributes-generated"
  | "gitattributes-vendored"
  | "gitattributes-negated"
  | "gitattributes-vendored-negated"
  | "gitattributes-comment-and-nonmatch"
  | "gitattributes-both-attrs-order"
  | "config-ignore";

interface NoiseCasePlan {
  kind: NoiseCaseKind;
  fileIndex: number;
}

interface StatsFileEntry {
  isNoise: boolean;
  isRenamed: boolean;
  additions: number;
  deletions: number;
}

const META_KINDS = ["full", "required-only", "no-pull-request"] as const;
type MetaKind = (typeof META_KINDS)[number];

interface StatsScenarioPlan {
  files: ReadonlyArray<StatsFileEntry>;
  maxChangedLines: number;
  meta: MetaKind;
}

interface HunkSpec {
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
  omitNewCountWhenOne: boolean;
}

interface HunkScenarioPlan {
  hasPatch: boolean;
  hunks: ReadonlyArray<HunkSpec>;
}

type RiskScenarioKind =
  | "clean-small-change"
  | "pkg-dependency-new"
  | "pkg-dependency-new-non-semver"
  | "pkg-dependency-new-wildcard-semver"
  | "pkg-dependency-updated-non-semver"
  | "pkg-dependency-major"
  | "pkg-dependency-minor-only"
  | "pkg-version-field-only"
  | "pkg-top-level-metadata-ignored"
  | "pkg-engines-field-only"
  | "pkg-engines-then-dependency-new"
  | "pkg-multi-hunk-scripts-then-dep"
  | "gomod-dependency-new"
  | "cargo-dependency-new"
  | "cargo-dev-dependency-new"
  | "cargo-hunk-header-context-dep"
  | "cargo-multi-hunk-dep-then-non-dep"
  | "cargo-package-section-ignored"
  | "pyproject-dependency-new"
  | "requirements-dependency-new"
  | "requirements-dependency-updated-not-new"
  | "db-migration-sql"
  | "config-env-file"
  | "config-env-test-env-file"
  | "config-env-patch"
  | "config-env-test-file-patch-ignored"
  | "config-env-diff-header-only"
  | "ci-deploy-workflow"
  | "ci-deploy-dockerfile"
  | "auth-builtin-path"
  | "auth-config-path"
  | "test-deletion"
  | "test-modified-not-deleted"
  | "test-insufficient-at-50"
  | "test-insufficient-with-noise-test-fixture"
  | "test-sufficient-at-49"
  | "test-sufficient-with-test-file"
  | "test-sufficient-noise-only-100"
  | "secret-aws-added"
  | "secret-gh-added"
  | "secret-pem-added"
  | "secret-generic-added"
  | "secret-removed-only";

interface RiskScenarioPlan {
  kind: RiskScenarioKind;
  extraLines: number;
}

interface PermutationScenarioPlan {
  riskKind: RiskScenarioKind;
  noiseKind: NoiseCaseKind;
  permutation: "reverse" | "rotate";
}

const noiseCaseKindArbitrary: fc.Arbitrary<NoiseCaseKind> = fc.constantFrom(
  "regular-code" as const,
  "lockfile" as const,
  "snapshot" as const,
  "mock" as const,
  "fixture" as const,
  "generated-path" as const,
  "directory-near-miss" as const,
  "generated-marker-do-not-edit" as const,
  "generated-marker-at-generated" as const,
  "generated-marker-hash-comment" as const,
  "generated-marker-block-comment-open" as const,
  "generated-marker-sql-comment" as const,
  "generated-marker-html-comment" as const,
  "generated-marker-header-line-5" as const,
  "generated-marker-non-comment-code" as const,
  "generated-marker-trailing-comment-after-code" as const,
  "generated-marker-late-line-ignored" as const,
  "generated-marker-removed-only" as const,
  "mock-dart" as const,
  "lockfile-dart" as const,
  "generated-path-dart-g" as const,
  "generated-path-dart-freezed" as const,
  "generated-path-dart-gr" as const,
  "generated-path-dart-gen" as const,
  "handwritten-dart-near-miss" as const,
  "generated-marker-dart" as const,
  "generated-marker-dart-deleted" as const,
  "generated-marker-dart-code-line" as const,
  "generated-marker-deleted-file" as const,
  "generated-marker-deleted-late-line" as const,
  "generated-marker-deleted-code-line" as const,
  "generated-marker-diff-header-only" as const,
  "gitattributes-generated" as const,
  "gitattributes-vendored" as const,
  "gitattributes-negated" as const,
  "gitattributes-vendored-negated" as const,
  "gitattributes-comment-and-nonmatch" as const,
  "gitattributes-both-attrs-order" as const,
  "config-ignore" as const,
);

const noiseCasePlanArbitrary: fc.Arbitrary<NoiseCasePlan> = fc.record({
  kind: noiseCaseKindArbitrary,
  fileIndex: fc.integer({ min: 1, max: 20 }),
});

const statsScenarioArbitrary: fc.Arbitrary<StatsScenarioPlan> = fc.record({
  files: fc.array(
    fc.record({
      isNoise: fc.boolean(),
      isRenamed: fc.boolean(),
      additions: fc.integer({ min: 0, max: 120 }),
      deletions: fc.integer({ min: 0, max: 120 }),
    }),
    { minLength: 0, maxLength: 6 },
  ),
  maxChangedLines: fc.integer({ min: 1, max: 300 }),
  meta: fc.constantFrom(...META_KINDS),
});

const hunkSpecArbitrary: fc.Arbitrary<HunkSpec> = fc.record({
  oldStart: fc.integer({ min: 1, max: 200 }),
  oldCount: fc.integer({ min: 0, max: 20 }),
  newStart: fc.integer({ min: 1, max: 200 }),
  newCount: fc.integer({ min: 0, max: 25 }),
  omitNewCountWhenOne: fc.boolean(),
});

const hunkScenarioArbitrary: fc.Arbitrary<HunkScenarioPlan> = fc.record({
  hasPatch: fc.boolean(),
  hunks: fc.array(hunkSpecArbitrary, { minLength: 0, maxLength: 4 }),
});

const riskScenarioKindArbitrary: fc.Arbitrary<RiskScenarioKind> = fc.constantFrom(
  "clean-small-change" as const,
  "pkg-dependency-new" as const,
  "pkg-dependency-new-non-semver" as const,
  "pkg-dependency-new-wildcard-semver" as const,
  "pkg-dependency-updated-non-semver" as const,
  "pkg-dependency-major" as const,
  "pkg-dependency-minor-only" as const,
  "pkg-version-field-only" as const,
  "pkg-top-level-metadata-ignored" as const,
  "pkg-engines-field-only" as const,
  "pkg-engines-then-dependency-new" as const,
  "pkg-multi-hunk-scripts-then-dep" as const,
  "gomod-dependency-new" as const,
  "cargo-dependency-new" as const,
  "cargo-dev-dependency-new" as const,
  "cargo-hunk-header-context-dep" as const,
  "cargo-multi-hunk-dep-then-non-dep" as const,
  "cargo-package-section-ignored" as const,
  "pyproject-dependency-new" as const,
  "requirements-dependency-new" as const,
  "requirements-dependency-updated-not-new" as const,
  "db-migration-sql" as const,
  "config-env-file" as const,
  "config-env-test-env-file" as const,
  "config-env-patch" as const,
  "config-env-test-file-patch-ignored" as const,
  "config-env-diff-header-only" as const,
  "ci-deploy-workflow" as const,
  "ci-deploy-dockerfile" as const,
  "auth-builtin-path" as const,
  "auth-config-path" as const,
  "test-deletion" as const,
  "test-modified-not-deleted" as const,
  "test-insufficient-at-50" as const,
  "test-insufficient-with-noise-test-fixture" as const,
  "test-sufficient-at-49" as const,
  "test-sufficient-with-test-file" as const,
  "test-sufficient-noise-only-100" as const,
  "secret-aws-added" as const,
  "secret-gh-added" as const,
  "secret-pem-added" as const,
  "secret-generic-added" as const,
  "secret-removed-only" as const,
);

const riskScenarioPlanArbitrary: fc.Arbitrary<RiskScenarioPlan> = fc.record({
  kind: riskScenarioKindArbitrary,
  extraLines: fc.integer({ min: 0, max: 10 }),
});

const permutationScenarioArbitrary: fc.Arbitrary<PermutationScenarioPlan> = fc.record({
  riskKind: riskScenarioKindArbitrary,
  noiseKind: noiseCaseKindArbitrary,
  permutation: fc.constantFrom("reverse" as const, "rotate" as const),
});

function makeBasePr(files: ReadonlyArray<PrFile>): PullRequestData {
  return {
    schemaVersion: 3,
    repo: "example/pr-storyboard",
    pullRequest: {
      number: 9,
      title: "Analyze deterministic PR facts",
      body: "Sample PR body",
      url: "https://github.com/example/pr-storyboard/pull/9",
      author: "octocat",
    },
    baseSha: "1111111",
    headSha: "2222222",
    commits: [{ sha: "2222222", message: "Update code" }],
    files: [...files],
  };
}

function makeConfig(overrides: Partial<StoryboardConfig> = {}): StoryboardConfig {
  return {
    language: overrides.language ?? "ja",
    ignore: overrides.ignore ?? [],
    tests: overrides.tests ?? [],
    risk: { authPaths: overrides.risk?.authPaths ?? [] },
    limits: { maxChangedLines: overrides.limits?.maxChangedLines ?? DEFAULT_LIMIT },
  };
}

function materializeNoiseScenario(plan: NoiseCasePlan): {
  pr: PrData;
  options: AnalyzePrOptions;
  expectedClassification: "included" | "noise";
  expectedExclusion: Exclusion | undefined;
} {
  const idx = plan.fileIndex;
  switch (plan.kind) {
    case "regular-code":
      return {
        pr: makeBasePr([
          {
            path: `src/service-${idx}.ts`,
            status: "modified",
            additions: 5,
            deletions: 1,
            patch: "@@ -1,2 +1,5 @@\n+// Regular module header comment\n+export const x = 1;\n",
          },
        ]),
        options: {},
        expectedClassification: "included",
        expectedExclusion: undefined,
      };
    case "lockfile":
      return {
        pr: makeBasePr([
          {
            path: idx % 2 === 0 ? "package-lock.json" : "services/api/yarn.lock",
            status: "modified",
            additions: 50,
            deletions: 20,
          },
        ]),
        options: {},
        expectedClassification: "noise",
        expectedExclusion: {
          source: "built-in",
          pattern: idx % 2 === 0 ? "package-lock.json" : "yarn.lock",
        },
      };
    case "snapshot":
      return {
        pr: makeBasePr([
          {
            path:
              idx % 2 === 0
                ? `src/ui/__snapshots__/card-${idx}.test.tsx.snap`
                : `src/ui/card-${idx}.snap`,
            status: "modified",
            additions: 12,
            deletions: 3,
          },
        ]),
        options: {},
        expectedClassification: "noise",
        expectedExclusion: {
          source: "built-in",
          pattern: idx % 2 === 0 ? "**/__snapshots__/**" : "*.snap",
        },
      };
    case "mock":
      return {
        pr: makeBasePr([
          {
            path:
              idx % 2 === 0 ? `src/__mocks__/client-${idx}.ts` : `src/api/client-${idx}.mock.ts`,
            status: "modified",
            additions: 8,
            deletions: 2,
          },
        ]),
        options: {},
        expectedClassification: "noise",
        expectedExclusion: {
          source: "built-in",
          pattern: idx % 2 === 0 ? "**/__mocks__/**" : "*.mock.*",
        },
      };
    case "fixture":
      return {
        pr: makeBasePr([
          {
            path: `tests/fixtures/case-${idx}.json`,
            status: "added",
            additions: 15,
            deletions: 0,
          },
        ]),
        options: {},
        expectedClassification: "noise",
        expectedExclusion: { source: "built-in", pattern: "**/fixtures/**" },
      };
    case "generated-path":
      return {
        pr: makeBasePr([
          {
            path:
              idx % 3 === 0
                ? `src/__generated__/schema-${idx}.ts`
                : idx % 3 === 1
                  ? `public/site-${idx}.min.css`
                  : `public/bundle-${idx}.min.js`,
            status: "modified",
            additions: 100,
            deletions: 10,
          },
        ]),
        options: {},
        expectedClassification: "noise",
        expectedExclusion: {
          source: "built-in",
          pattern: ["**/__generated__/**", "*.min.css", "*.min.js"][idx % 3] as string,
        },
      };
    case "directory-near-miss":
      // Directory names that a repository may use for hand-written code.
      return {
        pr: makeBasePr([
          {
            path: `${["vendor", "packages/ui/dist", "src/generated"][idx % 3]}/lib-${idx}.ts`,
            status: "modified",
            additions: 5,
            deletions: 1,
          },
        ]),
        options: {},
        expectedClassification: "included",
        expectedExclusion: undefined,
      };
    case "generated-marker-do-not-edit":
      return {
        pr: makeBasePr([
          {
            path: `src/proto/types-${idx}.ts`,
            status: "added",
            additions: 10,
            deletions: 0,
            patch:
              "@@ -0,0 +1,2 @@\n+// Code generated by protoc-gen. DO NOT EDIT.\n+export type A = 1;\n",
          },
        ]),
        options: {},
        expectedClassification: "noise",
        expectedExclusion: { source: "built-in" },
      };
    case "generated-marker-at-generated":
      return {
        pr: makeBasePr([
          {
            path: `src/graphql/ops-${idx}.ts`,
            status: "modified",
            additions: 4,
            deletions: 1,
            patch: "@@ -1,2 +1,4 @@\n // @generated\n+export const q = 1;\n",
          },
        ]),
        options: {},
        expectedClassification: "noise",
        expectedExclusion: { source: "built-in" },
      };
    case "generated-marker-hash-comment":
      return {
        pr: makeBasePr([
          {
            path: `scripts/schema-${idx}.py`,
            status: "added",
            additions: 2,
            deletions: 0,
            patch: "@@ -0,0 +1,2 @@\n+  # @generated\n+VALUE = 1\n",
          },
        ]),
        options: {},
        expectedClassification: "noise",
        expectedExclusion: { source: "built-in" },
      };
    case "generated-marker-block-comment-open":
      return {
        pr: makeBasePr([
          {
            path: `src/graphql/block-${idx}.ts`,
            status: "added",
            additions: 2,
            deletions: 0,
            patch: "@@ -0,0 +1,2 @@\n+/* @generated */\n+export const b = 1;\n",
          },
        ]),
        options: {},
        expectedClassification: "noise",
        expectedExclusion: { source: "built-in" },
      };
    case "generated-marker-sql-comment":
      return {
        pr: makeBasePr([
          {
            path: `db/queries-${idx}.sql`,
            status: "added",
            additions: 2,
            deletions: 0,
            patch: "@@ -0,0 +1,2 @@\n+-- Code generated by sqlc. DO NOT EDIT.\n+SELECT 1;\n",
          },
        ]),
        options: {},
        expectedClassification: "noise",
        expectedExclusion: { source: "built-in" },
      };
    case "generated-marker-html-comment":
      return {
        pr: makeBasePr([
          {
            path: `public/page-${idx}.html`,
            status: "added",
            additions: 2,
            deletions: 0,
            patch: "@@ -0,0 +1,2 @@\n+<!-- @generated -->\n+<div>ok</div>\n",
          },
        ]),
        options: {},
        expectedClassification: "noise",
        expectedExclusion: { source: "built-in" },
      };
    case "generated-marker-header-line-5":
      return {
        pr: makeBasePr([
          {
            path: `src/header5-${idx}.ts`,
            status: "added",
            additions: 5,
            deletions: 0,
            patch:
              "@@ -0,0 +1,5 @@\n+/*\n+ * header line 2\n+ * header line 3\n+ * header line 4\n+ * @generated\n",
          },
        ]),
        options: {},
        expectedClassification: "noise",
        expectedExclusion: { source: "built-in" },
      };
    case "generated-marker-non-comment-code":
      return {
        pr: makeBasePr([
          {
            path: `src/marker-detector-${idx}.ts`,
            status: "added",
            additions: 3,
            deletions: 0,
            patch:
              idx % 2 === 0
                ? "@@ -0,0 +1,2 @@\n+export const MARKER = /@generated/i;\n+export const ok = true;\n"
                : '@@ -0,0 +1,3 @@\n+import { x } from "./x";\n+\n+const msg = "Code generated by tool. DO NOT EDIT.";\n',
          },
        ]),
        options: {},
        expectedClassification: "included",
        expectedExclusion: undefined,
      };
    case "generated-marker-trailing-comment-after-code":
      return {
        pr: makeBasePr([
          {
            path: `src/trailing-comment-${idx}.ts`,
            status: "added",
            additions: 2,
            deletions: 0,
            patch:
              "@@ -0,0 +1,2 @@\n+export const value = 1; // @generated\n+export const ok = 2;\n",
          },
        ]),
        options: {},
        expectedClassification: "included",
        expectedExclusion: undefined,
      };
    case "generated-marker-late-line-ignored":
      return {
        pr: makeBasePr([
          {
            path: `src/analyzer-${idx}.ts`,
            status: "modified",
            additions: 6,
            deletions: 0,
            patch:
              "@@ -1,5 +1,6 @@\n line1\n line2\n line3\n line4\n line5\n+const re = /@generated/;\n@@ -80,1 +81,2 @@\n+const msg = 'Code generated by tool. DO NOT EDIT.';\n",
          },
        ]),
        options: {},
        expectedClassification: "included",
        expectedExclusion: undefined,
      };
    case "generated-marker-removed-only":
      return {
        pr: makeBasePr([
          {
            path: `src/handwritten-${idx}.ts`,
            status: "modified",
            additions: 3,
            deletions: 1,
            patch: "@@ -1,2 +1,3 @@\n-// @generated\n+export const manual = true;\n",
          },
        ]),
        options: {},
        expectedClassification: "included",
        expectedExclusion: undefined,
      };
    case "mock-dart":
      return {
        pr: makeBasePr([
          {
            path: `lib/api/client_${idx}.mocks.dart`,
            status: "modified",
            additions: 8,
            deletions: 2,
          },
        ]),
        options: {},
        expectedClassification: "noise",
        expectedExclusion: { source: "built-in", pattern: "*.mocks.dart" },
      };
    case "lockfile-dart":
      return {
        pr: makeBasePr([
          {
            path: idx % 2 === 0 ? "pubspec.lock" : `packages/app_${idx}/pubspec.lock`,
            status: "modified",
            additions: 50,
            deletions: 20,
          },
        ]),
        options: {},
        expectedClassification: "noise",
        expectedExclusion: { source: "built-in", pattern: "pubspec.lock" },
      };
    case "generated-path-dart-g":
      return {
        pr: makeBasePr([
          {
            path: `lib/models/user_${idx}.g.dart`,
            status: "modified",
            additions: 100,
            deletions: 10,
          },
        ]),
        options: {},
        expectedClassification: "noise",
        expectedExclusion: { source: "built-in", pattern: "*.g.dart" },
      };
    case "generated-path-dart-freezed":
      return {
        pr: makeBasePr([
          {
            path: `lib/models/user_${idx}.freezed.dart`,
            status: "modified",
            additions: 100,
            deletions: 10,
          },
        ]),
        options: {},
        expectedClassification: "noise",
        expectedExclusion: { source: "built-in", pattern: "*.freezed.dart" },
      };
    case "generated-path-dart-gr":
      return {
        pr: makeBasePr([
          {
            path: `lib/models/user_${idx}.gr.dart`,
            status: "modified",
            additions: 100,
            deletions: 10,
          },
        ]),
        options: {},
        expectedClassification: "noise",
        expectedExclusion: { source: "built-in", pattern: "*.gr.dart" },
      };
    case "generated-path-dart-gen":
      return {
        pr: makeBasePr([
          {
            path: `lib/models/user_${idx}.gen.dart`,
            status: "modified",
            additions: 100,
            deletions: 10,
          },
        ]),
        options: {},
        expectedClassification: "noise",
        expectedExclusion: { source: "built-in", pattern: "*.gen.dart" },
      };
    case "handwritten-dart-near-miss":
      // Names that end in the same letters without the dot that marks a generated file.
      return {
        pr: makeBasePr([
          {
            path: ["lib/debug.dart", "lib/gen.dart", "lib/freezed.dart", "lib/gr.dart"][
              idx % 4
            ] as string,
            status: "modified",
            additions: 5,
            deletions: 1,
          },
        ]),
        options: {},
        expectedClassification: "included",
        expectedExclusion: undefined,
      };
    case "generated-marker-dart":
      return {
        pr: makeBasePr([
          {
            path: `lib/src/schema_${idx}.dart`,
            status: "added",
            additions: 2,
            deletions: 0,
            patch:
              "@@ -0,0 +1,2 @@\n+// GENERATED CODE - DO NOT MODIFY BY HAND\n+class Schema {}\n",
          },
        ]),
        options: {},
        expectedClassification: "noise",
        expectedExclusion: { source: "built-in" },
      };
    case "generated-marker-dart-deleted":
      return {
        pr: makeBasePr([
          {
            path: `test/schema_${idx}_test.dart`,
            status: "deleted",
            additions: 0,
            deletions: 2,
            patch: "@@ -1,2 +0,0 @@\n-// GENERATED CODE - DO NOT MODIFY BY HAND\n-void main() {}\n",
          },
        ]),
        options: {},
        expectedClassification: "noise",
        expectedExclusion: { source: "built-in" },
      };
    case "generated-marker-dart-code-line":
      return {
        pr: makeBasePr([
          {
            path: `lib/src/builder_${idx}.dart`,
            status: "added",
            additions: 1,
            deletions: 0,
            patch: "@@ -0,0 +1,1 @@\n+const header = 'GENERATED CODE - DO NOT MODIFY BY HAND';\n",
          },
        ]),
        options: {},
        expectedClassification: "included",
        expectedExclusion: undefined,
      };
    case "generated-marker-deleted-file": {
      // The marker sits on old line 1 to 5, below the rest of the header comment.
      const line = (idx % 5) + 1;
      return {
        pr: makeBasePr([
          {
            path: `internal/store/store_${idx}_test.go`,
            status: "deleted",
            additions: 0,
            deletions: line + 1,
            patch: [
              `@@ -1,${line + 1} +0,0 @@`,
              ...Array.from({ length: line - 1 }, (_, i) => `-// header line ${i + 1}`),
              "-// Code generated by MockGen. DO NOT EDIT.",
              "-package store",
            ].join("\n"),
          },
        ]),
        options: {},
        expectedClassification: "noise",
        expectedExclusion: { source: "built-in" },
      };
    }
    case "generated-marker-deleted-late-line": {
      const line = 6 + (idx % 3);
      return {
        pr: makeBasePr([
          {
            path: `internal/store/late_${idx}.go`,
            status: "deleted",
            additions: 0,
            deletions: line,
            patch: [
              `@@ -1,${line} +0,0 @@`,
              ...Array.from({ length: line - 1 }, (_, i) => `-// header line ${i + 1}`),
              "-// Code generated by MockGen. DO NOT EDIT.",
            ].join("\n"),
          },
        ]),
        options: {},
        expectedClassification: "included",
        expectedExclusion: undefined,
      };
    }
    case "generated-marker-deleted-code-line":
      return {
        pr: makeBasePr([
          {
            path: `src/old-detector-${idx}.ts`,
            status: "deleted",
            additions: 0,
            deletions: 2,
            patch:
              "@@ -1,2 +0,0 @@\n-export const MARKER = /@generated/i;\n-export const ok = true;\n",
          },
        ]),
        options: {},
        expectedClassification: "included",
        expectedExclusion: undefined,
      };
    case "generated-marker-diff-header-only":
      return {
        pr: makeBasePr([
          {
            path: `src/header-only-${idx}.ts`,
            status: "modified",
            additions: 2,
            deletions: 0,
            patch: "+++ b/src/@generated/file.ts\n@@ -1,1 +1,2 @@\n+export const real = 1;\n",
          },
        ]),
        options: {},
        expectedClassification: "included",
        expectedExclusion: undefined,
      };
    case "gitattributes-generated":
      return {
        pr: makeBasePr([
          {
            path: `proto/api-${idx}.pb.go`,
            status: "modified",
            additions: 20,
            deletions: 5,
          },
        ]),
        options: {
          gitattributes: `# generated protobufs\n*.pb.go ${idx % 2 === 0 ? "linguist-generated" : "linguist-generated=true"}\n`,
        },
        expectedClassification: "noise",
        expectedExclusion: { source: "gitattributes", pattern: "*.pb.go" },
      };
    case "gitattributes-vendored":
      return {
        pr: makeBasePr([
          {
            path: `third_party/lib-${idx}.ts`,
            status: "modified",
            additions: 10,
            deletions: 2,
          },
        ]),
        options: {
          gitattributes: `third_party/** ${idx % 2 === 0 ? "linguist-vendored" : "linguist-vendored=true"}\n`,
        },
        expectedClassification: "noise",
        expectedExclusion: { source: "gitattributes", pattern: "third_party/**" },
      };
    case "gitattributes-negated":
      return {
        pr: makeBasePr([
          {
            path: `proto/hand-${idx}.pb.go`,
            status: "modified",
            additions: 6,
            deletions: 1,
          },
        ]),
        options: {
          gitattributes: `*.pb.go linguist-generated=true\nproto/hand-*.pb.go ${idx % 2 === 0 ? "-linguist-generated" : "linguist-generated=false"}\n`,
        },
        expectedClassification: "included",
        expectedExclusion: undefined,
      };
    case "gitattributes-vendored-negated":
      return {
        pr: makeBasePr([
          {
            path: `third_party/keep-${idx}.ts`,
            status: "modified",
            additions: 4,
            deletions: 1,
          },
        ]),
        options: {
          gitattributes: `third_party/** linguist-vendored=true\nthird_party/keep-*.ts ${idx % 2 === 0 ? "-linguist-vendored" : "linguist-vendored=false"}\n`,
        },
        expectedClassification: "included",
        expectedExclusion: undefined,
      };
    case "gitattributes-comment-and-nonmatch":
      return {
        pr: makeBasePr([
          {
            path: `#comment-${idx}.ts`,
            status: "modified",
            additions: 3,
            deletions: 1,
          },
        ]),
        options: {
          gitattributes:
            "\n#comment-*.ts linguist-generated\nonlypattern\n*.ts text=auto\n*.pb.go linguist-generated\n",
        },
        expectedClassification: "included",
        expectedExclusion: undefined,
      };
    case "gitattributes-both-attrs-order":
      return {
        pr: makeBasePr([
          {
            path: `ext/dual-${idx}.ts`,
            status: "modified",
            additions: 3,
            deletions: 1,
          },
        ]),
        options: {
          gitattributes: "ext/** linguist-generated=true\next/dual-*.ts linguist-vendored=true\n",
        },
        expectedClassification: "noise",
        expectedExclusion: { source: "gitattributes", pattern: "ext/**" },
      };
    case "config-ignore":
      return {
        pr: makeBasePr([
          {
            path: `custom_auto/file-${idx}.ts`,
            status: "modified",
            additions: 9,
            deletions: 1,
          },
        ]),
        options: {
          config: makeConfig({ ignore: ["custom_auto/**"] }),
        },
        expectedClassification: "noise",
        expectedExclusion: { source: "config", pattern: "custom_auto/**" },
      };
  }
}

function buildPatchFromHunks(hunks: ReadonlyArray<HunkSpec>): string {
  const lines: Array<string> = [];
  for (const hunk of hunks) {
    const newHeader =
      hunk.newCount === 1 && hunk.omitNewCountWhenOne
        ? `+${hunk.newStart}`
        : `+${hunk.newStart},${hunk.newCount}`;
    lines.push(`@@ -${hunk.oldStart},${hunk.oldCount} ${newHeader} @@`);
    if (hunk.newCount > 0) {
      lines.push("+const line = 1;");
    } else {
      lines.push("-const removed = 1;");
    }
  }
  return `${lines.join("\n")}\n`;
}

/** One signal; the fields past these three are the values its kind carries. */
interface ExpectedRiskSignature {
  kind: string;
  severity: string;
  evidencePaths: ReadonlyArray<string>;
  [value: string]: unknown;
}

function materializeRiskScenario(plan: RiskScenarioPlan): {
  pr: PrData;
  options: AnalyzePrOptions;
  expectedRisks: ReadonlyArray<ExpectedRiskSignature>;
  forbiddenSecretSubstrings: ReadonlyArray<string>;
} {
  const extra = plan.extraLines;
  switch (plan.kind) {
    case "clean-small-change":
      return {
        pr: makeBasePr([
          {
            path: "src/math.ts",
            status: "modified",
            additions: 5 + extra,
            deletions: 2,
            patch: "@@ -1,2 +1,5 @@\n+export const add = (a: number, b: number) => a + b;\n",
          },
        ]),
        options: {},
        expectedRisks: [],
        forbiddenSecretSubstrings: [],
      };
    case "pkg-dependency-new":
      return {
        pr: makeBasePr([
          {
            path: "package.json",
            status: "modified",
            additions: 1,
            deletions: 0,
            patch: '@@ -10,2 +10,3 @@\n   "dependencies": {\n+    "zod": "^4.0.0"\n   }\n',
          },
        ]),
        options: {},
        expectedRisks: [
          {
            kind: "dependency-new",
            severity: "medium",
            path: "package.json",
            packages: ["zod"],
            evidencePaths: ["package.json"],
          },
        ],
        forbiddenSecretSubstrings: [],
      };
    case "pkg-dependency-new-non-semver":
      return {
        pr: makeBasePr([
          {
            path: "package.json",
            status: "modified",
            additions: 3,
            deletions: 0,
            patch:
              '@@ -10,2 +10,5 @@\n   "dependencies": {\n+    "@org/shared": "workspace:*",\n+    "custom-lib": "github:org/repo",\n+    "tool": "latest"\n   }\n',
          },
        ]),
        options: {},
        expectedRisks: [
          {
            kind: "dependency-new",
            severity: "medium",
            path: "package.json",
            packages: ["@org/shared", "custom-lib", "tool"],
            evidencePaths: ["package.json"],
          },
        ],
        forbiddenSecretSubstrings: [],
      };
    case "pkg-dependency-new-wildcard-semver":
      return {
        pr: makeBasePr([
          {
            path: "package.json",
            status: "modified",
            additions: 1,
            deletions: 0,
            patch: '@@ -10,2 +10,3 @@\n   "dependencies": {\n+    "lodash": "4.x"\n   }\n',
          },
        ]),
        options: {},
        expectedRisks: [
          {
            kind: "dependency-new",
            severity: "medium",
            path: "package.json",
            packages: ["lodash"],
            evidencePaths: ["package.json"],
          },
        ],
        forbiddenSecretSubstrings: [],
      };
    case "pkg-dependency-updated-non-semver":
      return {
        pr: makeBasePr([
          {
            path: "package.json",
            status: "modified",
            additions: 1,
            deletions: 1,
            patch:
              '@@ -10,3 +10,3 @@\n   "dependencies": {\n-    "@org/shared": "workspace:^"\n+    "@org/shared": "workspace:*"\n   }\n',
          },
        ]),
        options: {},
        expectedRisks: [],
        forbiddenSecretSubstrings: [],
      };
    case "pkg-dependency-major":
      return {
        pr: makeBasePr([
          {
            path: "package.json",
            status: "modified",
            additions: 1,
            deletions: 1,
            patch: '@@ -10,3 +10,3 @@\n-    "vitest": "^4.1.0",\n+    "vitest": "^5.0.0",\n',
          },
        ]),
        options: {},
        expectedRisks: [
          {
            kind: "dependency-major",
            severity: "high",
            path: "package.json",
            packages: ["vitest"],
            evidencePaths: ["package.json"],
          },
        ],
        forbiddenSecretSubstrings: [],
      };
    case "pkg-dependency-minor-only":
      return {
        pr: makeBasePr([
          {
            path: "package.json",
            status: "modified",
            additions: 1,
            deletions: 1,
            patch: '@@ -10,3 +10,3 @@\n-    "vitest": "^5.0.0",\n+    "vitest": "^5.1.2",\n',
          },
        ]),
        options: {},
        expectedRisks: [],
        forbiddenSecretSubstrings: [],
      };
    case "pkg-version-field-only":
      return {
        pr: makeBasePr([
          {
            path: "package.json",
            status: "modified",
            additions: 1,
            deletions: 1,
            patch: '@@ -1,4 +1,4 @@\n-  "version": "1.0.0",\n+  "version": "2.0.0",\n',
          },
        ]),
        options: {},
        expectedRisks: [],
        forbiddenSecretSubstrings: [],
      };
    case "pkg-top-level-metadata-ignored":
      return {
        pr: makeBasePr([
          {
            path: "package.json",
            status: "modified",
            additions: 5,
            deletions: 1,
            patch:
              '+++ b/package.json\n@@ -1,4 +1,8 @@\n-  "description": "Old summary",\n+  "description": "New summary",\n+  "type": "module",\n+  "license": "MIT",\n+  "repository": "github:org/repo",\n+  "homepage": "https://example.com/app",\n',
          },
        ]),
        options: {},
        expectedRisks: [],
        forbiddenSecretSubstrings: [],
      };
    case "pkg-engines-field-only":
      return {
        pr: makeBasePr([
          {
            path: "package.json",
            status: "modified",
            additions: 2,
            deletions: 1,
            patch:
              '@@ -4,3 +4,4 @@\n   "engines": {\n-    "node": ">=18.0.0"\n+    "node": ">=20.0.0",\n+    "npm": ">=10.0.0"\n   }\n',
          },
        ]),
        options: {},
        expectedRisks: [],
        forbiddenSecretSubstrings: [],
      };
    case "pkg-engines-then-dependency-new":
      return {
        pr: makeBasePr([
          {
            path: "package.json",
            status: "modified",
            additions: 2,
            deletions: 1,
            patch:
              '@@ -4,7 +4,8 @@\n   "engines": {\n-    "node": ">=18.0.0"\n+    "node": ">=20.0.0"\n   },\n   "dependencies": {\n+    "zod": "^4.0.0"\n   }\n',
          },
        ]),
        options: {},
        expectedRisks: [
          {
            kind: "dependency-new",
            severity: "medium",
            path: "package.json",
            packages: ["zod"],
            evidencePaths: ["package.json"],
          },
        ],
        forbiddenSecretSubstrings: [],
      };
    case "pkg-multi-hunk-scripts-then-dep":
      return {
        pr: makeBasePr([
          {
            path: "package.json",
            status: "modified",
            additions: 2,
            deletions: 0,
            patch:
              '@@ -6,3 +6,4 @@\n   "scripts": {\n+    "lint": "biome check ."\n   },\n@@ -40,2 +41,3 @@\n     "yaml": "^2.8.0",\n+    "left-pad": "^1.0.0"\n   }\n',
          },
        ]),
        options: {},
        expectedRisks: [
          {
            kind: "dependency-new",
            severity: "medium",
            path: "package.json",
            packages: ["left-pad"],
            evidencePaths: ["package.json"],
          },
        ],
        forbiddenSecretSubstrings: [],
      };
    case "gomod-dependency-new":
      return {
        pr: makeBasePr([
          {
            path: "go.mod",
            status: "modified",
            additions: 1,
            deletions: 0,
            patch: "@@ -5,2 +5,3 @@\n require (\n+\tgithub.com/pkg/errors v0.9.1\n )\n",
          },
        ]),
        options: {},
        expectedRisks: [
          {
            kind: "dependency-new",
            severity: "medium",
            path: "go.mod",
            packages: ["github.com/pkg/errors"],
            evidencePaths: ["go.mod"],
          },
        ],
        forbiddenSecretSubstrings: [],
      };
    case "cargo-dependency-new":
      return {
        pr: makeBasePr([
          {
            path: "Cargo.toml",
            status: "modified",
            additions: 1,
            deletions: 0,
            patch: '@@ -8,2 +8,3 @@\n [dependencies]\n+serde = "1.0"\n',
          },
        ]),
        options: {},
        expectedRisks: [
          {
            kind: "dependency-new",
            severity: "medium",
            path: "Cargo.toml",
            packages: ["serde"],
            evidencePaths: ["Cargo.toml"],
          },
        ],
        forbiddenSecretSubstrings: [],
      };
    case "cargo-dev-dependency-new":
      return {
        pr: makeBasePr([
          {
            path: "Cargo.toml",
            status: "modified",
            additions: 1,
            deletions: 0,
            patch: '@@ -12,2 +12,3 @@\n [dev-dependencies]\n+insta = { version = "1.39" }\n',
          },
        ]),
        options: {},
        expectedRisks: [
          {
            kind: "dependency-new",
            severity: "medium",
            path: "Cargo.toml",
            packages: ["insta"],
            evidencePaths: ["Cargo.toml"],
          },
        ],
        forbiddenSecretSubstrings: [],
      };
    case "cargo-hunk-header-context-dep":
      return {
        pr: makeBasePr([
          {
            path: "Cargo.toml",
            status: "modified",
            additions: 1,
            deletions: 0,
            patch: '@@ -42,2 +42,3 @@ [dependencies]\n tokio = "1.0"\n+serde = "1.0"\n',
          },
        ]),
        options: {},
        expectedRisks: [
          {
            kind: "dependency-new",
            severity: "medium",
            path: "Cargo.toml",
            packages: ["serde"],
            evidencePaths: ["Cargo.toml"],
          },
        ],
        forbiddenSecretSubstrings: [],
      };
    case "cargo-multi-hunk-dep-then-non-dep":
      return {
        pr: makeBasePr([
          {
            path: "Cargo.toml",
            status: "modified",
            additions: 2,
            deletions: 1,
            patch:
              '@@ -8,2 +8,2 @@\n [dependencies]\n-serde = "1.0"\n+serde = "1.1"\n@@ -1,2 +1,3 @@\n+edition = "2024"\n',
          },
        ]),
        options: {},
        expectedRisks: [],
        forbiddenSecretSubstrings: [],
      };
    case "cargo-package-section-ignored":
      return {
        pr: makeBasePr([
          {
            path: "Cargo.toml",
            status: "modified",
            additions: 2,
            deletions: 1,
            patch:
              '@@ -1,4 +1,5 @@\n+edition = "2024"\n [package]\n name = "mycrate"\n-version = "0.1.0"\n+version = "0.2.0"\n',
          },
        ]),
        options: {},
        expectedRisks: [],
        forbiddenSecretSubstrings: [],
      };
    case "pyproject-dependency-new":
      return {
        pr: makeBasePr([
          {
            path: "pyproject.toml",
            status: "modified",
            additions: 1,
            deletions: 0,
            patch: '@@ -10,2 +10,3 @@\n dependencies = [\n+  "httpx>=0.27.0",\n ]\n',
          },
        ]),
        options: {},
        expectedRisks: [
          {
            kind: "dependency-new",
            severity: "medium",
            path: "pyproject.toml",
            packages: ["httpx"],
            evidencePaths: ["pyproject.toml"],
          },
        ],
        forbiddenSecretSubstrings: [],
      };
    case "requirements-dependency-new":
      return {
        pr: makeBasePr([
          {
            path: "requirements.txt",
            status: "modified",
            additions: 1,
            deletions: 0,
            patch: "@@ -1,2 +1,3 @@\n requests==2.32.0\n+pydantic>=2.7.0\n",
          },
        ]),
        options: {},
        expectedRisks: [
          {
            kind: "dependency-new",
            severity: "medium",
            path: "requirements.txt",
            packages: ["pydantic"],
            evidencePaths: ["requirements.txt"],
          },
        ],
        forbiddenSecretSubstrings: [],
      };
    case "requirements-dependency-updated-not-new":
      return {
        pr: makeBasePr([
          {
            path: "requirements.txt",
            status: "modified",
            additions: 1,
            deletions: 1,
            patch: "@@ -1,2 +1,2 @@\n-requests==2.31.0\n+requests==2.32.0\n",
          },
        ]),
        options: {},
        expectedRisks: [],
        forbiddenSecretSubstrings: [],
      };
    case "db-migration-sql":
      return {
        pr: makeBasePr([
          {
            path: "db/migrations/20260601_add_sessions.sql",
            status: "added",
            additions: 12,
            deletions: 0,
            patch: "@@ -0,0 +1,12 @@\n+CREATE TABLE sessions (id TEXT PRIMARY KEY);\n",
          },
        ]),
        options: {},
        expectedRisks: [
          {
            kind: "db-migration",
            severity: "high",
            path: "db/migrations/20260601_add_sessions.sql",
            evidencePaths: ["db/migrations/20260601_add_sessions.sql"],
          },
        ],
        forbiddenSecretSubstrings: [],
      };
    case "config-env-file":
      return {
        pr: makeBasePr([
          {
            path: ".env.example",
            status: "modified",
            additions: 2,
            deletions: 0,
            patch: "@@ -1,2 +1,4 @@\n+FEATURE_FLAG_X=true\n",
          },
        ]),
        options: {},
        expectedRisks: [
          {
            kind: "config-env",
            severity: "medium",
            path: ".env.example",
            subject: "environment",
            evidencePaths: [".env.example"],
          },
        ],
        forbiddenSecretSubstrings: [],
      };
    case "config-env-test-env-file":
      return {
        pr: makeBasePr([
          {
            path: ".env.test.local",
            status: "modified",
            additions: 1,
            deletions: 0,
            patch: "@@ -1,1 +1,2 @@\n+API_URL=http://localhost\n",
          },
        ]),
        options: {},
        expectedRisks: [
          {
            kind: "config-env",
            severity: "medium",
            path: ".env.test.local",
            subject: "environment",
            evidencePaths: [".env.test.local"],
          },
        ],
        forbiddenSecretSubstrings: [],
      };
    case "config-env-patch":
      return {
        pr: makeBasePr([
          {
            path: "src/client.ts",
            status: "modified",
            additions: 3,
            deletions: 0,
            patch: "@@ -1,2 +1,5 @@\n+const endpoint = process.env.API_ENDPOINT;\n",
          },
        ]),
        options: {},
        expectedRisks: [
          {
            kind: "config-env",
            severity: "medium",
            path: "src/client.ts",
            subject: "environment",
            evidencePaths: ["src/client.ts"],
          },
        ],
        forbiddenSecretSubstrings: [],
      };
    case "config-env-test-file-patch-ignored":
      return {
        pr: makeBasePr([
          {
            path: "src/client.test.ts",
            status: "modified",
            additions: 2,
            deletions: 0,
            patch: "@@ -1,1 +1,3 @@\n+const fixture = 'process.env.API_ENDPOINT';\n",
          },
          {
            path: "tests/acceptance/analyze/analyze-pr.test.ts",
            status: "modified",
            additions: 2,
            deletions: 0,
            patch: "@@ -1,1 +1,3 @@\n+const patch = '+const flag = process.env.SESSION_STRICT;';\n",
          },
          {
            path: "oracles/analyze/analyze-pr.oracle.test.ts",
            status: "modified",
            additions: 2,
            deletions: 0,
            patch:
              "@@ -1,1 +1,3 @@\n+const sample = '+const endpoint = process.env.API_ENDPOINT;';\n",
          },
        ]),
        options: {},
        expectedRisks: [],
        forbiddenSecretSubstrings: [],
      };
    case "config-env-diff-header-only":
      return {
        pr: makeBasePr([
          {
            path: "src/plain.ts",
            status: "modified",
            additions: 1,
            deletions: 0,
            patch: "+++ b/src/process.env.ts\n@@ -1,1 +1,2 @@\n+export const ok = true;\n",
          },
        ]),
        options: {},
        expectedRisks: [],
        forbiddenSecretSubstrings: [],
      };
    case "ci-deploy-workflow":
      return {
        pr: makeBasePr([
          {
            path: ".github/workflows/deploy.yml",
            status: "modified",
            additions: 6,
            deletions: 1,
            patch: "@@ -1,2 +1,6 @@\n+name: deploy\n",
          },
        ]),
        options: {},
        expectedRisks: [
          {
            kind: "ci-deploy",
            severity: "high",
            evidencePaths: [".github/workflows/deploy.yml"],
          },
        ],
        forbiddenSecretSubstrings: [],
      };
    case "ci-deploy-dockerfile":
      return {
        pr: makeBasePr([
          {
            path: "Dockerfile",
            status: "modified",
            additions: 4,
            deletions: 1,
            patch: "@@ -1,2 +1,4 @@\n+FROM node:22-slim\n",
          },
        ]),
        options: {},
        expectedRisks: [{ kind: "ci-deploy", severity: "high", evidencePaths: ["Dockerfile"] }],
        forbiddenSecretSubstrings: [],
      };
    case "auth-builtin-path":
      return {
        pr: makeBasePr([
          {
            path: "src/auth/session.ts",
            status: "modified",
            additions: 8,
            deletions: 2,
            patch: "@@ -1,2 +1,8 @@\n+export const cookieOpts = { httpOnly: true };\n",
          },
        ]),
        options: {},
        expectedRisks: [
          {
            kind: "auth-permission",
            severity: "high",
            path: "src/auth/session.ts",
            evidencePaths: ["src/auth/session.ts"],
          },
        ],
        forbiddenSecretSubstrings: [],
      };
    case "auth-config-path":
      return {
        pr: makeBasePr([
          {
            path: "src/guards/policy.ts",
            status: "modified",
            additions: 5,
            deletions: 1,
            patch: "@@ -1,2 +1,5 @@\n+export const check = () => true;\n",
          },
        ]),
        options: {
          config: makeConfig({ risk: { authPaths: ["src/guards/**"] } }),
        },
        expectedRisks: [
          {
            kind: "auth-permission",
            severity: "high",
            path: "src/guards/policy.ts",
            evidencePaths: ["src/guards/policy.ts"],
          },
        ],
        forbiddenSecretSubstrings: [],
      };
    case "test-deletion":
      return {
        pr: makeBasePr([
          {
            path: "src/math.test.ts",
            status: "deleted",
            additions: 0,
            deletions: 25,
          },
        ]),
        options: {},
        expectedRisks: [
          {
            kind: "test-deletion",
            severity: "high",
            path: "src/math.test.ts",
            deletedImplementations: [],
            evidencePaths: ["src/math.test.ts"],
          },
        ],
        forbiddenSecretSubstrings: [],
      };
    case "test-modified-not-deleted":
      return {
        pr: makeBasePr([
          {
            path: "src/math.test.ts",
            status: "modified",
            additions: 5,
            deletions: 2,
          },
        ]),
        options: {},
        expectedRisks: [],
        forbiddenSecretSubstrings: [],
      };
    case "test-insufficient-at-50":
      return {
        pr: makeBasePr([
          {
            path: "src/engine.ts",
            status: "modified",
            additions: TEST_INSUFFICIENT_THRESHOLD + extra,
            deletions: 0,
          },
        ]),
        options: {},
        expectedRisks: [
          {
            kind: "test-insufficient",
            severity: "medium",
            changedLines: TEST_INSUFFICIENT_THRESHOLD + extra,
            evidencePaths: ["src/engine.ts"],
          },
        ],
        forbiddenSecretSubstrings: [],
      };
    case "test-insufficient-with-noise-test-fixture":
      return {
        pr: makeBasePr([
          {
            path: "src/engine.ts",
            status: "modified",
            additions: TEST_INSUFFICIENT_THRESHOLD + extra,
            deletions: 0,
          },
          {
            path: "tests/fixtures/sample.json",
            status: "modified",
            additions: 10,
            deletions: 0,
          },
        ]),
        options: {},
        expectedRisks: [
          {
            kind: "test-insufficient",
            severity: "medium",
            changedLines: TEST_INSUFFICIENT_THRESHOLD + extra,
            evidencePaths: ["src/engine.ts"],
          },
        ],
        forbiddenSecretSubstrings: [],
      };
    case "test-sufficient-at-49":
      return {
        pr: makeBasePr([
          {
            path: "src/engine.ts",
            status: "modified",
            additions: 30,
            deletions: 19,
          },
        ]),
        options: {},
        expectedRisks: [],
        forbiddenSecretSubstrings: [],
      };
    case "test-sufficient-with-test-file":
      return {
        pr: makeBasePr([
          {
            path: "src/engine.ts",
            status: "modified",
            additions: 70 + extra,
            deletions: 10,
          },
          {
            path: "src/engine.test.ts",
            status: "modified",
            additions: 15,
            deletions: 0,
          },
        ]),
        options: {},
        expectedRisks: [],
        forbiddenSecretSubstrings: [],
      };
    case "test-sufficient-noise-only-100":
      return {
        pr: makeBasePr([
          {
            path: "package-lock.json",
            status: "modified",
            additions: 100,
            deletions: 20,
          },
        ]),
        options: {},
        expectedRisks: [],
        forbiddenSecretSubstrings: [],
      };
    case "secret-aws-added":
      return {
        pr: makeBasePr([
          {
            path: "src/upload.ts",
            status: "modified",
            additions: 2,
            deletions: 0,
            patch: `@@ -1,2 +1,4 @@\n+const key = "${SYNTHETIC_AWS_KEY}";\n`,
          },
        ]),
        options: {},
        expectedRisks: [
          {
            kind: "secret-suspect",
            severity: "high",
            path: "src/upload.ts",
            secret: "aws-access-key",
            evidencePaths: ["src/upload.ts"],
          },
        ],
        forbiddenSecretSubstrings: [SYNTHETIC_AWS_KEY],
      };
    case "secret-gh-added":
      return {
        pr: makeBasePr([
          {
            path: "src/sync.ts",
            status: "modified",
            additions: 2,
            deletions: 0,
            patch: `@@ -1,2 +1,4 @@\n+const token = "${SYNTHETIC_GH_TOKEN}";\n`,
          },
        ]),
        options: {},
        expectedRisks: [
          {
            kind: "secret-suspect",
            severity: "high",
            path: "src/sync.ts",
            secret: "github-token",
            evidencePaths: ["src/sync.ts"],
          },
        ],
        forbiddenSecretSubstrings: [SYNTHETIC_GH_TOKEN],
      };
    case "secret-pem-added":
      return {
        pr: makeBasePr([
          {
            path: "src/cert.ts",
            status: "modified",
            additions: 2,
            deletions: 0,
            patch: `@@ -1,2 +1,4 @@\n+const pem = "${SYNTHETIC_PEM_HEADER}";\n`,
          },
        ]),
        options: {},
        expectedRisks: [
          {
            kind: "secret-suspect",
            severity: "high",
            path: "src/cert.ts",
            secret: "private-key-header",
            evidencePaths: ["src/cert.ts"],
          },
        ],
        forbiddenSecretSubstrings: [SYNTHETIC_PEM_HEADER],
      };
    case "secret-generic-added":
      return {
        pr: makeBasePr([
          {
            path: "src/integration.ts",
            status: "modified",
            additions: 2,
            deletions: 0,
            patch: `@@ -1,2 +1,4 @@\n+const api_key = "${SYNTHETIC_GENERIC_SECRET}";\n`,
          },
        ]),
        options: {},
        expectedRisks: [
          {
            kind: "secret-suspect",
            severity: "high",
            path: "src/integration.ts",
            secret: "hardcoded-literal",
            evidencePaths: ["src/integration.ts"],
          },
        ],
        forbiddenSecretSubstrings: [SYNTHETIC_GENERIC_SECRET],
      };
    case "secret-removed-only":
      return {
        pr: makeBasePr([
          {
            path: "src/cleanup.ts",
            status: "modified",
            additions: 1,
            deletions: 1,
            patch: `@@ -1,2 +1,2 @@\n-const oldKey = "${SYNTHETIC_AWS_KEY}";\n+const oldKey = "";\n`,
          },
        ]),
        options: {},
        expectedRisks: [],
        forbiddenSecretSubstrings: [SYNTHETIC_AWS_KEY],
      };
  }
}

function getObs(
  observations: ReadonlyArray<Observation>,
  checkpoint: string,
  lawName: string,
): { ok: true; value: unknown } | { ok: false; result: ReturnType<typeof violation> } {
  const threw = observations.find((entry) => entry.checkpoint === "threw");
  if (threw !== undefined) {
    return {
      ok: false,
      result: violation("threw", `analyzePr threw: ${String(threw.value)}`, lawName, {
        actual: threw.value,
        expected: null,
      }),
    };
  }
  const found = observations.find((entry) => entry.checkpoint === checkpoint);
  if (found === undefined) {
    return {
      ok: false,
      result: violation(checkpoint, `missing ${checkpoint} observation`, lawName, {
        actual: undefined,
        expected: "present",
      }),
    };
  }
  return { ok: true, value: found.value };
}

function sortRiskSignatures(
  risks: ReadonlyArray<ExpectedRiskSignature>,
): Array<ExpectedRiskSignature> {
  return [...risks]
    .map((risk) => ({ ...risk, evidencePaths: [...risk.evidencePaths].sort() }))
    .sort((a, b) =>
      a.kind === b.kind
        ? a.evidencePaths.join(",").localeCompare(b.evidencePaths.join(","))
        : a.kind.localeCompare(b.kind),
    );
}

// Law 1: Schema consistency, exclusion discipline, stats totals, and included-line truncation.
oracleProperty({
  id: "analyze-schema-and-stats-consistency",
  owns: ["src/core/analyze/analyze-pr.ts"],
  law: {
    statement:
      "For every valid PrData and config, analyzePr(pr, options) returns a Facts object preserving every file once, with accurate stats totals, an exclusion on every noise file, none on any included file, and stats.truncated equal to whether included changed lines exceed limits.maxChangedLines.",
    authority: AUTHORITY_STATS,
    limits:
      "Up to 6 files per PR with additions/deletions in [0, 120] and maxChangedLines in [1, 300].",
  },
  histories: {
    arbitrary: statsScenarioArbitrary,
    runs: 100,
    fixedSeeds: [42],
    states: [
      "empty-pr",
      "exact-limit-not-truncated",
      "over-limit-by-one-truncated",
      "noise-over-limit-not-truncated",
      "renamed-file-previous-path",
      "omitted-optional-meta",
      "no-pull-request",
    ],
    constructed: [
      {
        name: "empty PR produces zero stats and truncated false",
        enters: ["empty-pr"],
        build: (): StatsScenarioPlan => ({
          files: [],
          maxChangedLines: 50,
          meta: "full",
        }),
      },
      {
        name: "included changed lines equal to maxChangedLines is not truncated",
        enters: ["exact-limit-not-truncated"],
        build: (): StatsScenarioPlan => ({
          files: [{ isNoise: false, isRenamed: false, additions: 30, deletions: 20 }],
          maxChangedLines: 50,
          meta: "full",
        }),
      },
      {
        name: "included changed lines exceeding maxChangedLines by one is truncated",
        enters: ["over-limit-by-one-truncated"],
        build: (): StatsScenarioPlan => ({
          files: [{ isNoise: false, isRenamed: false, additions: 31, deletions: 20 }],
          maxChangedLines: 50,
          meta: "full",
        }),
      },
      {
        name: "large noise file alone does not trigger truncation",
        enters: ["noise-over-limit-not-truncated"],
        build: (): StatsScenarioPlan => ({
          files: [
            { isNoise: true, isRenamed: false, additions: 120, deletions: 120 },
            { isNoise: false, isRenamed: false, additions: 10, deletions: 5 },
          ],
          maxChangedLines: 50,
          meta: "full",
        }),
      },
      {
        name: "renamed file preserves previousPath and status",
        enters: ["renamed-file-previous-path"],
        build: (): StatsScenarioPlan => ({
          files: [{ isNoise: false, isRenamed: true, additions: 4, deletions: 2 }],
          maxChangedLines: 50,
          meta: "full",
        }),
      },
      {
        name: "omitted url and author stay omitted in facts.change.pullRequest",
        enters: ["omitted-optional-meta"],
        build: (): StatsScenarioPlan => ({
          files: [{ isNoise: false, isRenamed: false, additions: 3, deletions: 1 }],
          maxChangedLines: 50,
          meta: "required-only",
        }),
      },
      {
        name: "a change without a pull request gets none in facts.change",
        enters: ["no-pull-request"],
        build: (): StatsScenarioPlan => ({
          files: [{ isNoise: false, isRenamed: false, additions: 3, deletions: 1 }],
          maxChangedLines: 50,
          meta: "no-pull-request",
        }),
      },
    ],
  },
  model: (plan) => {
    const totalFiles = plan.files.length;
    const excludedFiles = plan.files.filter((file) => file.isNoise).length;
    const includedFiles = totalFiles - excludedFiles;
    const totalAdditions = plan.files.reduce((sum, file) => sum + file.additions, 0);
    const totalDeletions = plan.files.reduce((sum, file) => sum + file.deletions, 0);
    const includedChangedLines = plan.files
      .filter((file) => !file.isNoise)
      .reduce((sum, file) => sum + file.additions + file.deletions, 0);
    const expectedFiles = plan.files.map((entry, index) => ({
      path: entry.isNoise ? `dir-${index}/package-lock.json` : `src/mod-${index}.ts`,
      status: entry.isRenamed ? "renamed" : "modified",
      previousPath: entry.isRenamed ? `src/old-mod-${index}.ts` : null,
      additions: entry.additions,
      deletions: entry.deletions,
      changedLineRanges: [],
    }));
    return {
      schemaVersion: 3,
      change: {
        repo: "example/pr-storyboard",
        hasPullRequest: plan.meta !== "no-pull-request",
        pullRequest:
          plan.meta === "no-pull-request"
            ? null
            : {
                number: 9,
                title: "Analyze deterministic PR facts",
                body: "Sample PR body",
                hasUrl: plan.meta === "full",
                url:
                  plan.meta === "full" ? "https://github.com/example/pr-storyboard/pull/9" : null,
                hasAuthor: plan.meta === "full",
                author: plan.meta === "full" ? "octocat" : null,
              },
        baseSha: "1111111",
        headSha: "2222222",
      },
      files: expectedFiles,
      stats: {
        totalFiles,
        includedFiles,
        excludedFiles,
        totalAdditions,
        totalDeletions,
        truncated: includedChangedLines > plan.maxChangedLines,
      },
    };
  },
  reached: (plan) => {
    const states: Array<string> = [];
    if (plan.files.length === 0) states.push("empty-pr");
    const includedLines = plan.files
      .filter((file) => !file.isNoise)
      .reduce((sum, file) => sum + file.additions + file.deletions, 0);
    const noiseLines = plan.files
      .filter((file) => file.isNoise)
      .reduce((sum, file) => sum + file.additions + file.deletions, 0);
    if (includedLines === plan.maxChangedLines) states.push("exact-limit-not-truncated");
    if (includedLines === plan.maxChangedLines + 1) states.push("over-limit-by-one-truncated");
    if (noiseLines > plan.maxChangedLines && includedLines <= plan.maxChangedLines) {
      states.push("noise-over-limit-not-truncated");
    }
    if (plan.files.some((file) => file.isRenamed)) states.push("renamed-file-previous-path");
    if (plan.meta === "required-only") states.push("omitted-optional-meta");
    if (plan.meta === "no-pull-request") states.push("no-pull-request");
    return states;
  },
  driver: (plan, observe) => {
    const prFiles: Array<PrFile> = plan.files.map((entry, index) => ({
      path: entry.isNoise ? `dir-${index}/package-lock.json` : `src/mod-${index}.ts`,
      status: entry.isRenamed ? "renamed" : "modified",
      ...(entry.isRenamed ? { previousPath: `src/old-mod-${index}.ts` } : {}),
      additions: entry.additions,
      deletions: entry.deletions,
    }));
    const basePr = makeBasePr(prFiles);
    const { pullRequest: fullMeta, ...change } = basePr;
    const { number, title, body } = fullMeta;
    const pr: PrData =
      plan.meta === "no-pull-request"
        ? change
        : { ...change, pullRequest: plan.meta === "full" ? fullMeta : { number, title, body } };
    try {
      const facts = analyzePr(pr, {
        config: makeConfig({ limits: { maxChangedLines: plan.maxChangedLines } }),
      });
      const observed = facts.change;
      const observedPr = observed.pullRequest;
      observe("facts", {
        schemaVersion: facts.schemaVersion,
        change: {
          repo: observed.repo,
          hasPullRequest: "pullRequest" in observed,
          pullRequest:
            observedPr === undefined
              ? null
              : {
                  number: observedPr.number,
                  title: observedPr.title,
                  body: observedPr.body,
                  hasUrl: "url" in observedPr,
                  url: observedPr.url ?? null,
                  hasAuthor: "author" in observedPr,
                  author: observedPr.author ?? null,
                },
          baseSha: observed.baseSha,
          headSha: observed.headSha,
        },
        files: facts.files.map((file) => ({
          path: file.path,
          status: file.status,
          previousPath: "previousPath" in file ? (file.previousPath ?? null) : null,
          additions: file.additions,
          deletions: file.deletions,
          changedLineRanges: file.changedLineRanges,
        })),
        noiseReasonsValid: facts.files.every((file) =>
          file.classification === "noise"
            ? file.exclusion !== undefined && file.exclusion.pattern !== ""
            : file.exclusion === undefined,
        ),
        stats: facts.stats,
      });
    } catch (error) {
      observe("threw", error instanceof Error ? `${error.name}: ${error.message}` : String(error));
    }
  },
  check: (_plan, observations, expected) => {
    const obs = getObs(observations, "facts", "analyze-schema-and-stats-consistency");
    if (!obs.ok) return obs.result;
    const actual = obs.value as {
      schemaVersion: unknown;
      change: unknown;
      files: unknown;
      noiseReasonsValid: unknown;
      stats: unknown;
    };
    if (actual.noiseReasonsValid !== true) {
      return violation(
        "facts",
        "noise files must have an exclusion and included files must omit it",
        "analyze-schema-and-stats-consistency",
        { actual, expected: { noiseReasonsValid: true } },
      );
    }
    return (
      differs(
        "facts",
        "analyze-schema-and-stats-consistency",
        {
          schemaVersion: actual.schemaVersion,
          change: actual.change,
          files: actual.files,
          stats: actual.stats,
        },
        {
          schemaVersion: expected.schemaVersion,
          change: expected.change,
          files: expected.files,
          stats: expected.stats,
        },
        "facts metadata, files, or stats differed from model",
      ) ?? pass
    );
  },
  calibrations: [
    {
      name: "rejects noise lines triggering truncation",
      law: "analyze-schema-and-stats-consistency",
      history: { constructed: "large noise file alone does not trigger truncation" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "facts" && entry.value && typeof entry.value === "object"
            ? {
                ...entry,
                value: {
                  ...(entry.value as Record<string, unknown>),
                  stats: {
                    ...(entry.value as { stats: Record<string, unknown> }).stats,
                    truncated: true,
                  },
                },
              }
            : entry,
        ),
    },
  ],
});

// Law 2: Noise classification rules across config, .gitattributes (with negation), built-in patterns, and markers.
oracleProperty({
  id: "analyze-noise-classification-rules",
  owns: ["src/core/analyze/analyze-pr.ts"],
  work: { ratio: 1.01 },
  law: {
    statement:
      "For every file in pr.files that no negated ignore rule matches, analyzePr classifies it as noise, with the glob that decided and its source as the exclusion, iff it matches config ignore, an active .gitattributes linguist-generated/vendored rule (last match wins, honoring negation), a built-in lockfile (including pubspec.lock)/snapshot/mock (including *.mocks.dart)/fixture/generated-path (including *.g.dart, *.freezed.dart, *.gr.dart, and *.gen.dart) rule, or a generated-code marker (including Dart's GENERATED CODE - DO NOT MODIFY BY HAND) in a comment line (//, #, /*, *, --, <!--) within the first 5 lines of the new file (added/context patch lines), or of the old file (removed patch lines) when the file is deleted; otherwise included, in a vendor/, dist/, or generated/ directory too.",
    authority: AUTHORITY_NOISE,
    limits:
      "Representative files covering every built-in noise category, .gitattributes override/negation, and config ignore. How ignore rules combine is ignore-last-match-decides's promise.",
  },
  histories: {
    arbitrary: noiseCasePlanArbitrary,
    runs: 100,
    fixedSeeds: [42],
    states: [
      "noise-regular-code",
      "noise-lockfile",
      "noise-snapshot",
      "noise-mock",
      "noise-fixture",
      "noise-generated-path",
      "noise-directory-near-miss",
      "noise-generated-marker-do-not-edit",
      "noise-generated-marker-at-generated",
      "noise-generated-marker-hash-comment",
      "noise-generated-marker-block-comment-open",
      "noise-generated-marker-sql-comment",
      "noise-generated-marker-html-comment",
      "noise-generated-marker-header-line-5",
      "noise-generated-marker-non-comment-code",
      "noise-generated-marker-trailing-comment-after-code",
      "noise-generated-marker-late-line-ignored",
      "noise-generated-marker-removed-only",
      "noise-mock-dart",
      "noise-lockfile-dart",
      "noise-generated-path-dart-g",
      "noise-generated-path-dart-freezed",
      "noise-generated-path-dart-gr",
      "noise-generated-path-dart-gen",
      "noise-handwritten-dart-near-miss",
      "noise-generated-marker-dart",
      "noise-generated-marker-dart-deleted",
      "noise-generated-marker-dart-code-line",
      "noise-generated-marker-deleted-file",
      "noise-generated-marker-deleted-late-line",
      "noise-generated-marker-deleted-code-line",
      "noise-generated-marker-diff-header-only",
      "noise-gitattributes-generated",
      "noise-gitattributes-vendored",
      "noise-gitattributes-negated",
      "noise-gitattributes-vendored-negated",
      "noise-gitattributes-comment-and-nonmatch",
      "noise-gitattributes-both-attrs-order",
      "noise-config-ignore",
    ],
    constructed: (
      [
        "regular-code",
        "lockfile",
        "snapshot",
        "mock",
        "fixture",
        "generated-path",
        "directory-near-miss",
        "generated-marker-do-not-edit",
        "generated-marker-at-generated",
        "generated-marker-hash-comment",
        "generated-marker-block-comment-open",
        "generated-marker-sql-comment",
        "generated-marker-html-comment",
        "generated-marker-header-line-5",
        "generated-marker-non-comment-code",
        "generated-marker-trailing-comment-after-code",
        "generated-marker-late-line-ignored",
        "generated-marker-removed-only",
        "mock-dart",
        "lockfile-dart",
        "generated-path-dart-g",
        "generated-path-dart-freezed",
        "generated-path-dart-gr",
        "generated-path-dart-gen",
        "handwritten-dart-near-miss",
        "generated-marker-dart",
        "generated-marker-dart-deleted",
        "generated-marker-dart-code-line",
        "generated-marker-deleted-file",
        "generated-marker-deleted-late-line",
        "generated-marker-deleted-code-line",
        "generated-marker-diff-header-only",
        "gitattributes-generated",
        "gitattributes-vendored",
        "gitattributes-negated",
        "gitattributes-vendored-negated",
        "gitattributes-comment-and-nonmatch",
        "gitattributes-both-attrs-order",
        "config-ignore",
      ] as const
    ).map((kind) => ({
      name: `classifies ${kind}`,
      enters: [`noise-${kind}`],
      build: (base: NoiseCasePlan): NoiseCasePlan => ({ ...base, kind }),
    })),
  },
  model: (plan) => {
    const scenario = materializeNoiseScenario(plan);
    return {
      classification: scenario.expectedClassification,
      exclusion: scenario.expectedExclusion ?? null,
    };
  },
  reached: (plan) => [`noise-${plan.kind}`],
  driver: (plan, observe) => {
    const scenario = materializeNoiseScenario(plan);
    try {
      const facts = analyzePr(scenario.pr, scenario.options);
      const first = facts.files[0];
      observe("classification", {
        classification: first?.classification ?? null,
        exclusion: first?.exclusion ?? null,
      });
    } catch (error) {
      observe("threw", error instanceof Error ? `${error.name}: ${error.message}` : String(error));
    }
  },
  check: (_plan, observations, expected) => {
    const obs = getObs(observations, "classification", "analyze-noise-classification-rules");
    if (!obs.ok) return obs.result;
    return (
      differs(
        "classification",
        "analyze-noise-classification-rules",
        obs.value,
        expected,
        "file noise classification or exclusion differed from model",
      ) ?? pass
    );
  },
  calibrations: [
    {
      name: "rejects including a deleted generated file",
      law: "analyze-noise-classification-rules",
      history: { constructed: "classifies generated-marker-deleted-file" },
      driver: (_plan, observe) => {
        observe("classification", { classification: "included", exclusion: null });
      },
    },
    {
      name: "rejects including a generated Dart file",
      law: "analyze-noise-classification-rules",
      history: { constructed: "classifies generated-path-dart-g" },
      driver: (_plan, observe) => {
        observe("classification", { classification: "included", exclusion: null });
      },
    },
    {
      name: "rejects ignoring .gitattributes negation",
      law: "analyze-noise-classification-rules",
      history: { constructed: "classifies gitattributes-negated" },
      driver: (_plan, observe) => {
        observe("classification", {
          classification: "noise",
          exclusion: { source: "gitattributes", pattern: "*.pb.go" },
        });
      },
    },
  ],
});

// Law 3: Unified diff hunk extraction produces valid closed intervals for newCount > 0.
oracleProperty({
  id: "analyze-diff-line-ranges",
  owns: ["src/core/analyze/analyze-pr.ts"],
  law: {
    statement:
      "For every file in pr.files, changedLineRanges contains one closed interval { start, end } (1 <= start <= end) per unified diff hunk in file.patch with newCount > 0 ([newStart, newStart + newCount - 1]), and is empty when patch is absent or has only pure deletions (newCount === 0).",
    authority: AUTHORITY_RANGES,
    limits: "Unified diff hunk headers with positive start lines up to 200 and counts up to 25.",
  },
  histories: {
    arbitrary: hunkScenarioArbitrary,
    runs: 100,
    fixedSeeds: [42],
    states: [
      "patch-absent",
      "patch-single-line-omitted-count",
      "patch-multi-hunk",
      "patch-pure-deletion",
      "patch-mixed-deletion-and-addition",
    ],
    constructed: [
      {
        name: "absent patch yields empty ranges",
        enters: ["patch-absent"],
        build: (): HunkScenarioPlan => ({ hasPatch: false, hunks: [] }),
      },
      {
        name: "omitted count defaults to single line",
        enters: ["patch-single-line-omitted-count"],
        build: (): HunkScenarioPlan => ({
          hasPatch: true,
          hunks: [
            { oldStart: 1, oldCount: 1, newStart: 12, newCount: 1, omitNewCountWhenOne: true },
          ],
        }),
      },
      {
        name: "multiple hunks yield ordered closed ranges",
        enters: ["patch-multi-hunk"],
        build: (): HunkScenarioPlan => ({
          hasPatch: true,
          hunks: [
            { oldStart: 1, oldCount: 2, newStart: 5, newCount: 4, omitNewCountWhenOne: false },
            { oldStart: 20, oldCount: 1, newStart: 30, newCount: 3, omitNewCountWhenOne: false },
          ],
        }),
      },
      {
        name: "pure deletion hunk produces empty ranges",
        enters: ["patch-pure-deletion"],
        build: (): HunkScenarioPlan => ({
          hasPatch: true,
          hunks: [
            { oldStart: 10, oldCount: 5, newStart: 10, newCount: 0, omitNewCountWhenOne: false },
          ],
        }),
      },
      {
        name: "mixed deletion and addition hunks keep only positive newCount",
        enters: ["patch-mixed-deletion-and-addition"],
        build: (): HunkScenarioPlan => ({
          hasPatch: true,
          hunks: [
            { oldStart: 1, oldCount: 3, newStart: 1, newCount: 0, omitNewCountWhenOne: false },
            { oldStart: 10, oldCount: 1, newStart: 8, newCount: 2, omitNewCountWhenOne: false },
          ],
        }),
      },
    ],
  },
  model: (plan) => {
    if (!plan.hasPatch) {
      return { ranges: [] };
    }
    const ranges = plan.hunks
      .filter((hunk) => hunk.newCount > 0)
      .map((hunk) => ({ start: hunk.newStart, end: hunk.newStart + hunk.newCount - 1 }));
    return { ranges };
  },
  reached: (plan) => {
    if (!plan.hasPatch) return ["patch-absent"];
    const states: Array<string> = [];
    if (plan.hunks.some((h) => h.newCount === 1 && h.omitNewCountWhenOne)) {
      states.push("patch-single-line-omitted-count");
    }
    if (plan.hunks.filter((h) => h.newCount > 0).length >= 2) {
      states.push("patch-multi-hunk");
    }
    if (plan.hunks.length > 0 && plan.hunks.every((h) => h.newCount === 0)) {
      states.push("patch-pure-deletion");
    }
    if (plan.hunks.some((h) => h.newCount === 0) && plan.hunks.some((h) => h.newCount > 0)) {
      states.push("patch-mixed-deletion-and-addition");
    }
    return states;
  },
  driver: (plan, observe) => {
    const file: PrFile = {
      path: "src/ranges.ts",
      status: "modified",
      additions: 5,
      deletions: 1,
      ...(plan.hasPatch ? { patch: buildPatchFromHunks(plan.hunks) } : {}),
    };
    try {
      const facts = analyzePr(makeBasePr([file]));
      observe("ranges", { ranges: facts.files[0]?.changedLineRanges ?? [] });
    } catch (error) {
      observe("threw", error instanceof Error ? `${error.name}: ${error.message}` : String(error));
    }
  },
  check: (_plan, observations, expected) => {
    const obs = getObs(observations, "ranges", "analyze-diff-line-ranges");
    if (!obs.ok) return obs.result;
    return (
      differs(
        "ranges",
        "analyze-diff-line-ranges",
        obs.value,
        expected,
        "extracted changedLineRanges differed from unified diff hunks",
      ) ?? pass
    );
  },
  calibrations: [
    {
      name: "rejects off-by-one hunk end line",
      law: "analyze-diff-line-ranges",
      history: { constructed: "multiple hunks yield ordered closed ranges" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "ranges" && entry.value && typeof entry.value === "object"
            ? {
                ...entry,
                value: {
                  ranges: (
                    entry.value as { ranges: Array<{ start: number; end: number }> }
                  ).ranges.map((r) => ({ start: r.start, end: r.end + 1 })),
                },
              }
            : entry,
        ),
    },
  ],
});

// Law 4: Deterministic risk signal detection with non-leaking secret signals and grounded evidence paths.
oracleProperty({
  id: "analyze-deterministic-risk-signals",
  owns: ["src/core/analyze/analyze-pr.ts"],
  law: {
    statement:
      "For every PrData and config, analyzePr emits the exact deterministic risk signals matching changed files and patches (dependency-new, dependency-major, db-migration, config-env from .env files or from env-var patch references in files that are neither tests nor docs, ci-deploy, auth-permission, test-deletion, test-insufficient, secret-suspect), citing only files present in pr.files and never leaking matched secret strings into any value of a signal; its histories raise none of the verification-change kinds owned by verification-changes.oracle.test.ts.",
    authority: AUTHORITY_RISKS,
    limits:
      "Covers all Phase 1 deterministic risk kinds excluding tree-sitter public-api and over-engineering (#13) and the verification-change kinds (#46, verification-changes.oracle.test.ts).",
  },
  histories: {
    arbitrary: riskScenarioPlanArbitrary,
    runs: 100,
    fixedSeeds: [42],
    states: [
      "risk-clean-small-change",
      "risk-pkg-dependency-new",
      "risk-pkg-dependency-new-non-semver",
      "risk-pkg-dependency-new-wildcard-semver",
      "risk-pkg-dependency-updated-non-semver",
      "risk-pkg-dependency-major",
      "risk-pkg-dependency-minor-only",
      "risk-pkg-version-field-only",
      "risk-pkg-top-level-metadata-ignored",
      "risk-pkg-engines-field-only",
      "risk-pkg-engines-then-dependency-new",
      "risk-pkg-multi-hunk-scripts-then-dep",
      "risk-gomod-dependency-new",
      "risk-cargo-dependency-new",
      "risk-cargo-dev-dependency-new",
      "risk-cargo-hunk-header-context-dep",
      "risk-cargo-multi-hunk-dep-then-non-dep",
      "risk-cargo-package-section-ignored",
      "risk-pyproject-dependency-new",
      "risk-requirements-dependency-new",
      "risk-requirements-dependency-updated-not-new",
      "risk-db-migration-sql",
      "risk-config-env-file",
      "risk-config-env-test-env-file",
      "risk-config-env-patch",
      "risk-config-env-test-file-patch-ignored",
      "risk-config-env-diff-header-only",
      "risk-ci-deploy-workflow",
      "risk-ci-deploy-dockerfile",
      "risk-auth-builtin-path",
      "risk-auth-config-path",
      "risk-test-deletion",
      "risk-test-modified-not-deleted",
      "risk-test-insufficient-at-50",
      "risk-test-insufficient-with-noise-test-fixture",
      "risk-test-sufficient-at-49",
      "risk-test-sufficient-with-test-file",
      "risk-test-sufficient-noise-only-100",
      "risk-secret-aws-added",
      "risk-secret-gh-added",
      "risk-secret-pem-added",
      "risk-secret-generic-added",
      "risk-secret-removed-only",
    ],
    constructed: (
      [
        "clean-small-change",
        "pkg-dependency-new",
        "pkg-dependency-new-non-semver",
        "pkg-dependency-new-wildcard-semver",
        "pkg-dependency-updated-non-semver",
        "pkg-dependency-major",
        "pkg-dependency-minor-only",
        "pkg-version-field-only",
        "pkg-top-level-metadata-ignored",
        "pkg-engines-field-only",
        "pkg-engines-then-dependency-new",
        "pkg-multi-hunk-scripts-then-dep",
        "gomod-dependency-new",
        "cargo-dependency-new",
        "cargo-dev-dependency-new",
        "cargo-hunk-header-context-dep",
        "cargo-multi-hunk-dep-then-non-dep",
        "cargo-package-section-ignored",
        "pyproject-dependency-new",
        "requirements-dependency-new",
        "requirements-dependency-updated-not-new",
        "db-migration-sql",
        "config-env-file",
        "config-env-test-env-file",
        "config-env-patch",
        "config-env-test-file-patch-ignored",
        "config-env-diff-header-only",
        "ci-deploy-workflow",
        "ci-deploy-dockerfile",
        "auth-builtin-path",
        "auth-config-path",
        "test-deletion",
        "test-modified-not-deleted",
        "test-insufficient-at-50",
        "test-insufficient-with-noise-test-fixture",
        "test-sufficient-at-49",
        "test-sufficient-with-test-file",
        "test-sufficient-noise-only-100",
        "secret-aws-added",
        "secret-gh-added",
        "secret-pem-added",
        "secret-generic-added",
        "secret-removed-only",
      ] as const
    ).map((kind) => ({
      name: `risk detector handles ${kind}`,
      enters: [`risk-${kind}`],
      build: (base: RiskScenarioPlan): RiskScenarioPlan => ({ ...base, kind }),
    })),
  },
  model: (plan) => {
    const scenario = materializeRiskScenario(plan);
    return {
      expectedRisks: sortRiskSignatures(scenario.expectedRisks),
      forbiddenSecretSubstrings: scenario.forbiddenSecretSubstrings,
    };
  },
  reached: (plan) => [`risk-${plan.kind}`],
  driver: (plan, observe) => {
    const scenario = materializeRiskScenario(plan);
    const knownPaths = new Set(scenario.pr.files.map((file) => file.path));
    try {
      const facts = analyzePr(scenario.pr, scenario.options);
      const serializedRisks = JSON.stringify(facts.risks);
      const leakedSecret = scenario.forbiddenSecretSubstrings.some((secret) =>
        serializedRisks.includes(JSON.stringify(secret).slice(1, -1)),
      );
      const allEvidenceKnown = facts.risks.every(
        (risk) =>
          Array.isArray(risk.evidence) &&
          risk.evidence.length > 0 &&
          risk.evidence.every((ref) => knownPaths.has(ref.path)),
      );
      observe("risks", {
        signatures: sortRiskSignatures(
          facts.risks.map(({ constraint: _area, hardToReverse: _hard, evidence, ...values }) => ({
            ...values,
            evidencePaths: Array.isArray(evidence) ? evidence.map((ref) => ref.path) : [],
          })),
        ),
        leakedSecret,
        allEvidenceKnown,
      });
    } catch (error) {
      observe("threw", error instanceof Error ? `${error.name}: ${error.message}` : String(error));
    }
  },
  check: (_plan, observations, expected) => {
    const obs = getObs(observations, "risks", "analyze-deterministic-risk-signals");
    if (!obs.ok) return obs.result;
    const actual = obs.value as {
      signatures: Array<ExpectedRiskSignature>;
      leakedSecret: boolean;
      allEvidenceKnown: boolean;
    };
    if (actual.leakedSecret) {
      return violation(
        "risks",
        "risk signal leaked matched raw secret value",
        "analyze-deterministic-risk-signals",
        { actual, expected: { leakedSecret: false } },
      );
    }
    if (!actual.allEvidenceKnown) {
      return violation(
        "risks",
        "risk signal cited unknown/missing evidence",
        "analyze-deterministic-risk-signals",
        { actual, expected: { allEvidenceKnown: true } },
      );
    }
    return (
      differs(
        "risks",
        "analyze-deterministic-risk-signals",
        actual.signatures,
        expected.expectedRisks,
        "emitted deterministic risk signals differed from model",
      ) ?? pass
    );
  },
  calibrations: [
    {
      name: "rejects leaked raw secret in a risk value",
      law: "analyze-deterministic-risk-signals",
      history: { constructed: "risk detector handles secret-aws-added" },
      driver: (_plan, observe) => {
        observe("risks", {
          signatures: [
            {
              kind: "secret-suspect",
              severity: "high",
              path: "src/upload.ts",
              secret: "aws-access-key",
              evidencePaths: ["src/upload.ts"],
            },
          ],
          leakedSecret: true,
          allEvidenceKnown: true,
        });
      },
    },
    {
      name: "rejects missing test-insufficient signal at 50 lines",
      law: "analyze-deterministic-risk-signals",
      history: { constructed: "risk detector handles test-insufficient-at-50" },
      driver: (_plan, observe) => {
        observe("risks", {
          signatures: [],
          leakedSecret: false,
          allEvidenceKnown: true,
        });
      },
    },
  ],
});

// Law 5: Determinism across repeated calls and permutation invariance over pr.files.
oracleProperty({
  id: "analyze-deterministic-and-order-independent",
  owns: ["src/core/analyze/analyze-pr.ts"],
  law: {
    statement:
      "For every PrData and config, analyzePr produces identical results on repeated calls, and permuting pr.files preserves every file's classification, exclusion, changedLineRanges, stats, and the emitted risk signal set.",
    authority: AUTHORITY_DETERMINISM,
    limits: "Checks reverse and rotate permutations of combined multi-file PRs.",
  },
  histories: {
    arbitrary: permutationScenarioArbitrary,
    runs: 100,
    fixedSeeds: [42],
    states: ["perm-reverse", "perm-rotate"],
    constructed: [
      {
        name: "reversing pr.files preserves facts semantics",
        enters: ["perm-reverse"],
        build: (base): PermutationScenarioPlan => ({ ...base, permutation: "reverse" }),
      },
      {
        name: "rotating pr.files preserves facts semantics",
        enters: ["perm-rotate"],
        build: (base): PermutationScenarioPlan => ({ ...base, permutation: "rotate" }),
      },
    ],
  },
  model: () => ({ deterministic: true, orderIndependent: true }),
  reached: (plan) => [`perm-${plan.permutation}`],
  driver: (plan, observe) => {
    const riskScenario = materializeRiskScenario({ kind: plan.riskKind, extraLines: 0 });
    const noiseScenario = materializeNoiseScenario({ kind: plan.noiseKind, fileIndex: 7 });

    const multiRiskFiles: Array<PrFile> = [
      {
        path: "db/migrations/a_second.sql",
        status: "added",
        additions: 5,
        deletions: 0,
      },
      {
        path: "db/migrations/B_first.sql",
        status: "added",
        additions: 5,
        deletions: 0,
      },
      {
        path: ".github/workflows/ci.yml",
        status: "modified",
        additions: 3,
        deletions: 1,
      },
    ];

    const seenPaths = new Set<string>();
    const combinedFiles: Array<PrFile> = [];
    for (const file of [...riskScenario.pr.files, ...noiseScenario.pr.files, ...multiRiskFiles]) {
      if (!seenPaths.has(file.path)) {
        seenPaths.add(file.path);
        combinedFiles.push(file);
      }
    }

    const mergedConfig = makeConfig({
      ignore: noiseScenario.options.config?.ignore ?? [],
      risk: { authPaths: riskScenario.options.config?.risk.authPaths ?? [] },
    });
    const options: AnalyzePrOptions = {
      config: mergedConfig,
      ...(noiseScenario.options.gitattributes !== undefined
        ? { gitattributes: noiseScenario.options.gitattributes }
        : {}),
    };

    const pr = makeBasePr(combinedFiles);
    const permutedFiles =
      plan.permutation === "reverse"
        ? [...combinedFiles].reverse()
        : combinedFiles.length <= 1
          ? [...combinedFiles]
          : [...combinedFiles.slice(1), combinedFiles[0] as PrFile];
    const permutedPr = makeBasePr(permutedFiles);

    const normalizeFacts = (facts: Facts) => ({
      stats: facts.stats,
      filesByPath: [...facts.files]
        .sort((a: FactFile, b: FactFile) => a.path.localeCompare(b.path))
        .map((file) => ({
          path: file.path,
          classification: file.classification,
          exclusion: file.exclusion ?? null,
          changedLineRanges: file.changedLineRanges,
        })),
      risks: facts.risks,
    });

    try {
      const first = analyzePr(pr, options);
      const second = analyzePr(pr, options);
      const permuted = analyzePr(permutedPr, options);
      const sortKeys = first.risks.map((risk): [string, string] => [
        risk.kind,
        "path" in risk ? risk.path : "",
      ]);
      const isCodeUnitSorted = sortKeys.every(([kind, path], idx) => {
        const [previousKind, previousPath] = sortKeys[idx - 1] ?? ["", ""];
        return previousKind < kind || (previousKind === kind && previousPath <= path);
      });
      observe("comparison", {
        first,
        second,
        firstNormalized: normalizeFacts(first),
        permutedNormalized: normalizeFacts(permuted),
        isCodeUnitSorted,
      });
    } catch (error) {
      observe("threw", error instanceof Error ? `${error.name}: ${error.message}` : String(error));
    }
  },
  check: (_plan, observations) => {
    const obs = getObs(observations, "comparison", "analyze-deterministic-and-order-independent");
    if (!obs.ok) return obs.result;
    const actual = obs.value as {
      first: unknown;
      second: unknown;
      firstNormalized: unknown;
      permutedNormalized: unknown;
      isCodeUnitSorted: boolean;
    };
    if (!actual.isCodeUnitSorted) {
      return violation(
        "comparison",
        "risks were not sorted in locale-independent UTF-16 code-unit order",
        "analyze-deterministic-and-order-independent",
        {
          actual: actual.firstNormalized,
          expected: "risks in code-unit order of kind, then of path",
        },
      );
    }
    const repeatDiff = differs(
      "comparison",
      "analyze-deterministic-and-order-independent",
      actual.second,
      actual.first,
      "repeated calls returned different Facts",
    );
    if (repeatDiff !== undefined) return repeatDiff;

    return (
      differs(
        "comparison",
        "analyze-deterministic-and-order-independent",
        actual.permutedNormalized,
        actual.firstNormalized,
        "permuting pr.files altered analyzed facts or risks",
      ) ?? pass
    );
  },
  calibrations: [
    {
      name: "rejects order-dependent risk list",
      law: "analyze-deterministic-and-order-independent",
      history: { constructed: "reversing pr.files preserves facts semantics" },
      driver: (_plan, observe) => {
        observe("comparison", {
          first: { ok: 1 },
          second: { ok: 1 },
          firstNormalized: { risks: [{ kind: "a" }] },
          permutedNormalized: { risks: [{ kind: "b" }] },
          isCodeUnitSorted: true,
        });
      },
    },
  ],
});
