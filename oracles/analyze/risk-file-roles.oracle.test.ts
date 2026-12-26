/**
 * This oracle owns the promise that deterministic facts follow a file's role: test files and docs
 * do not raise path-based risks, comment-only edits do not raise the auth keyword risk, and the
 * verification files are exactly the files at head that a default test runner collects. It checks `Facts.risks` and
 * `Facts.verificationFiles` from `analyzePr`, `Facts.files[].exportChanges` from `analyzePrDeep`,
 * and the array from `detectOverEngineeringSignals`, and owns `analyze-pr.ts`, `public-api.ts`, and
 * `over-engineering.ts`, where each detector consults the role.
 *
 * ```ts
 * analyzePr(prTouching("tests/auth/engine.ts")) // → no auth-permission signal
 * analyzePr(prEditingOnlyComments("auth/engine.py")) // → no auth-permission signal
 * analyzePr(prMixingCommentAndCode("auth/engine.ts")) // → auth-permission: not comment-only
 * analyzePr(prDeleting("core/engine.ts", "core/engine.test.ts")) // → test-deletion "low", deletedImplementations: ["core/engine.ts"]
 * analyzePrDeep(prAddingAnExportTo("core/engine.md")) // → no exportChanges on the file
 * analyzePr(prDeleting("docs/core/engine.test.ts")) // → test-deletion "high": docs/ is no role
 * analyzePr({ ...pr, headFiles: ["tests/a.test.ts", "tests/fakes/a.ts", "__tests__/b.ts"] })
 *   .verificationFiles // → ["__tests__/b.ts", "tests/a.test.ts", ...the PR's surviving tests]
 * ```
 *
 * Why does `testdata/core/engine.ts` not silence `test-insufficient`, while `tests/core/engine.ts`
 * does? Both are in a test directory, but `testdata/` holds test inputs, not tests, so its files
 * hold no test code; and `.env.test.engine`, though test-named, is a data file that raises
 * `config-env` whatever its role.
 *
 * Three roles decide every rule here: a test file, a doc file, and a data file. A file is a doc by
 * its extension alone, so code and tests under `docs/` are judged like any other. A diff is
 * comment-only when every changed line is a whole comment in the file's own language, including the
 * `*` lines of a block comment that the diff shows only in part. Which paths
 * and diffs take each role, across every language's conventions, look-alikes, comment syntaxes,
 * file headers, and disguised lines, is `file-roles.ts`'s promise, checked against the same model
 * by `src/core/analyze/file-roles.test.ts`. This oracle checks how each detector follows the role
 * it is given, so it draws each role from a few representative paths.
 *
 * For every PR, the built-in auth keyword rule raises `auth-permission` only for a file that is
 * neither a test nor a doc and whose diff is not comment-only, while a `risk.authPaths` match
 * raises it for any file. For every PR, `config-env` is raised for a `.env` file whatever its role,
 * and for any other file only when it is neither a test nor a doc and its diff adds an environment
 * reference: a `config/` directory alone says nothing about configuration, since it often holds
 * ordinary code. `db-migration` is raised only for files that are neither tests nor docs, and a
 * comment-only diff still raises it. For every PR, `test-insufficient` counts only included code
 * files (not tests, docs, data, `.github/**`, noise, or Rust), fires at 50 such lines when no
 * included test-code file changed, and cites only the files it counts. For every deleted test-code file, `test-deletion` is `low` and carries the
 * paths of the implementations when an included code file with the same subject is deleted in the same PR, and
 * `high` otherwise; a noise file (a snapshot, mock, or fixture) raises none. For every changed
 * file, a test or doc file carries no export change and `detectOverEngineeringSignals` emits nothing
 * for it, and a new export that nothing references is no over-engineering signal in any file. For every PR and head listing, `verificationFiles` lists once each, in UTF-16 order, the
 * paths that the listing names or that the PR keeps (not deletes) and that a default test runner
 * collects: a test-named file (not `conftest.py`), a JavaScript or TypeScript file under
 * `__tests__/`, or a `.rs` file directly in `tests/`; never a snapshot, doc, data file, or
 * `testdata/` file. So `tests/support/fakes/scm.ts` silences `test-insufficient` but is no
 * evidence that a behavior is verified. A PR's own test counts even when the listing is missing or
 * truncated (docs/adr/0016-mapping-behavior-to-verification.md). All of these rest on
 * docs/adr/0005-deterministic-shallow-analysis.md and the decision recorded in each law's
 * authority. A break shows up as a high-severity signal on a test or doc, or as a missing signal on
 * production code.
 *
 * The model reads each history's construction: the directory, the naming convention, the
 * extension, the stem, the separator, and the content kind. It never matches the rendered path,
 * so it shares no glob with production. Constructed histories enter each representative role, the
 * `//`, `#`, and `--` comment syntaxes, a hunk with no changed line, a diff without a patch, noise
 * areas, backslash paths, and the deletion pairings; each is merged with the generated history
 * when the merge keeps it in its state. The driver records every signal of the law's kind with its
 * severity, evidence, and every value the kind carries, and the check compares them exactly.
 *
 * Limits: each role comes from a few representative paths (see above); roles come from paths and
 * diff lines only, so Rust inline `#[cfg(test)]` modules are not seen, and `test-insufficient`
 * leaves Rust out instead of calling it untested; `test-deletion` pairs
 * by file name, so a test named after a different subject stays `high`. Rendered paths use five
 * stems and up to five files per PR.
 */

import { differs, type Observation, oracleProperty, pass, violation } from "@tanstack/oracles";
import {
  analyzePr,
  analyzePrDeep,
  createTreeSitterCodeParser,
  detectOverEngineeringSignals,
} from "../../src/core/analyze/index.js";
import type { FactFile, FactRiskSignal, PrData } from "../../src/core/schemas/index.js";
import {
  DOC_LINE_TIES,
  declaresAbstraction,
  EXPORT_FLAVORS,
  type ExpectedRisk,
  type ExportChange,
  type ExportPlan,
  expectedRisks,
  expectedVerificationFiles,
  exportPlanArbitrary,
  GUARDED_AUTH_PATHS,
  hasAuthKeyword,
  headListing,
  isCodeFile,
  isCollectedTestFile,
  isCommentOnly,
  isCountedCodeFile,
  isDataFile,
  isDocFile,
  isDotenvFile,
  isNoiseFile,
  isSnapshotFile,
  isTestCodeFile,
  isTestFile,
  isTestNaming,
  MAX_FILES,
  MAX_HEAD_ONLY_FILES,
  ORACLE_FLAVORS,
  ORACLE_PREFIXES,
  type Prefix,
  pathKey,
  type RoleFile,
  type RolePlan,
  renderExportSource,
  renderPatch,
  renderPath,
  roleFile,
  rolePlanArbitrary,
  STAR_CODE_REASONS,
  type Stem,
  splitFlavor,
  subjectOf,
  type VerificationPlan,
  verificationPlanArbitrary,
} from "./file-roles-model.js";

const parser = await createTreeSitterCodeParser();

const DECISION =
  "docs/adr/0005-deterministic-shallow-analysis.md; issue #32; Decision by Kei-naga (GitHub Kei-naga), 2026-12-13";
const NOISE_DECISION = "issue #84; Decision by Kei-naga (GitHub Kei-naga), 2026-12-22";
const DOC_DECISION =
  "issue #168; Decision by Kei-naga (GitHub Kei-naga), 2026-12-26: an extension (.md, .mdx, .rst, .adoc) alone makes a file a doc, so a docs/ directory decides no role";
const AUTHORITY_AUTH = `${DECISION}: the built-in auth keyword rule skips test files, doc files, and comment-only diffs (whole comments in the file's own language, blocks balanced within changed lines, headers only before the first hunk); an explicit risk.authPaths match always fires; ${NOISE_DECISION}: in a language with /* */ comments, a run of consecutive lines starting with * is a comment when it reaches the comment's opening or closing line within the hunk or fills the whole hunk; ${DOC_DECISION}`;
const AUTHORITY_CONFIG = `${DECISION}: config-env from added environment references skips test and doc files; .env files always raise config-env; ${NOISE_DECISION}: a config/ directory alone never raises config-env; ${DOC_DECISION}`;
const AUTHORITY_DB = `${DECISION}: db-migration skips test and doc files and still fires on comment-only edits; ${DOC_DECISION}`;
const AUTHORITY_INSUFFICIENT = `${DECISION}: test-insufficient counts and cites only included code files (not tests, docs, data files including .env, .github/**, or noise), and only included test files holding test code (not docs, data, or testdata/) silence it; ${NOISE_DECISION}: Rust files are neither counted nor cited, since a path cannot show their inline tests; ${DOC_DECISION}`;
const AUTHORITY_DELETION = `${DECISION}: a deleted test-code file whose implementation (an included code file with the same subject) is deleted in the same PR is downgraded to low and names it; docs, data files, testdata/, and noise files raise no test-deletion; issue #172; Decision by Kei-naga (GitHub Kei-naga), 2026-12-26: a signal carries values, not sentences: the deleted implementations are a list of paths; ${DOC_DECISION}`;
const AUTHORITY_API = `${DECISION}: the export diff skips test and doc files for every kind of change; docs/adr/0027-export-changes-as-facts.md; ${NOISE_DECISION}: an export change is reported as a fact on the changed file; ${DOC_DECISION}`;
const AUTHORITY_OVER = `${DECISION}: detectOverEngineeringSignals skips test and doc files, under the same role conventions as analyzePr; ${NOISE_DECISION}: a new export that nothing references is not an over-engineering signal; ${DOC_DECISION}`;
const ROLE_LIMITS =
  "Paths come from representative roles (no root, tests/, testdata/, docs/; plain or *.test.* names; ts, py, rs, md, json, .env, sql); which paths and diffs take each role is checked by src/core/analyze/file-roles.test.ts; no ignore or tests list is configured, whose effect is owned by file-handling.oracle.test.ts; up to 5 files per PR.";

const TEST_PREFIXES: ReadonlyArray<Prefix> = ORACLE_PREFIXES.filter((p) => p.startsWith("test"));
const isTestFlavor = (flavor: string): boolean => {
  const { ext, naming } = splitFlavor(flavor);
  return isTestNaming(ext, naming);
};
const TEST_FLAVORS = ORACLE_FLAVORS.filter(isTestFlavor);
const DOC_EXTS = ["md"] as const;
const DATA_EXTS = ["json", "dotenv"] as const;

function toObserved(risks: ReadonlyArray<FactRiskSignal>): Array<ExpectedRisk> {
  return risks.map(({ constraint: _area, hardToReverse: _hard, evidence, ...values }) => ({
    ...values,
    evidence: evidence.map((ref) => ref.path),
  }));
}

function getRisks(
  observations: ReadonlyArray<Observation>,
  law: string,
): { ok: true; value: Array<ExpectedRisk> } | { ok: false; result: ReturnType<typeof violation> } {
  const threw = observations.find((obs) => obs.checkpoint === "threw");
  if (threw !== undefined) {
    return {
      ok: false,
      result: violation("threw", `production threw: ${String(threw.value)}`, law, {
        actual: threw.value,
        expected: "no throw",
      }),
    };
  }
  const found = observations.find((obs) => obs.checkpoint === "risks");
  if (found === undefined) {
    return {
      ok: false,
      result: violation("risks", "driver recorded no risks observation", law, {
        actual: undefined,
        expected: "a risks observation",
      }),
    };
  }
  return { ok: true, value: found.value as Array<ExpectedRisk> };
}

function toPr(plan: RolePlan): PrData {
  return {
    schemaVersion: 3,
    repo: "example/pr-storyboard",
    pullRequest: {
      number: 32,
      title: "Touch files with different roles",
      body: "",
    },
    baseSha: "1111111",
    headSha: "2222222",
    commits: [{ sha: "2222222", message: "Touch files" }],
    files: plan.files.map((file) => {
      const patch = renderPatch(file);
      return {
        path: renderPath(file),
        status: file.status,
        additions: file.additions,
        deletions: file.deletions,
        ...(patch !== undefined ? { patch } : {}),
      };
    }),
  };
}

// The driver records every signal; each law's check keeps only the kinds its sentence speaks of.
function driveAnalyze(plan: RolePlan, observe: (checkpoint: string, value: unknown) => void): void {
  try {
    const facts = analyzePr(toPr(plan), {
      config: {
        language: "ja",
        ignore: [],
        tests: [],
        risk: { authPaths: [...GUARDED_AUTH_PATHS] },
        limits: { maxChangedLines: 20_000 },
      },
    });
    observe("risks", toObserved(facts.risks));
  } catch (error) {
    observe("threw", error instanceof Error ? `${error.name}: ${error.message}` : String(error));
  }
}

function checkKind(
  kind: string,
  law: string,
  observations: ReadonlyArray<Observation>,
  expected: ReadonlyArray<ExpectedRisk>,
) {
  const risks = getRisks(observations, law);
  if (!risks.ok) return risks.result;
  return (
    differs(
      "risks",
      law,
      risks.value.filter((risk) => risk.kind === kind),
      expected.filter((risk) => risk.kind === kind),
      `${kind} signals differed from the role model`,
    ) ?? pass
  );
}

const one = (file: Partial<RoleFile>): RolePlan => ({ files: [roleFile(file)] });
const many = (...files: Array<Partial<RoleFile>>): RolePlan => ({ files: files.map(roleFile) });

interface Construction {
  state: string;
  plan: RolePlan;
}

type Predicates = Record<string, (plan: RolePlan) => boolean>;

// Each constructed history keeps its own files first and fills the remaining slots with the
// generated history's files, so the surrounding files vary with the base. When a base file would
// take the history out of its state (a namesake, more code lines, a test), the construction alone
// is used instead.
function constructed(list: ReadonlyArray<Construction>, predicates: Predicates) {
  return list.map(({ state, plan }) => ({
    name: state,
    enters: [state],
    build: (base: RolePlan): RolePlan => {
      const taken = new Set(plan.files.map(pathKey));
      const merged: RolePlan = {
        files: [...plan.files, ...base.files.filter((file) => !taken.has(pathKey(file)))].slice(
          0,
          MAX_FILES,
        ),
      };
      return predicates[state]?.(merged) === true ? merged : plan;
    },
  }));
}

function reachedFrom(list: ReadonlyArray<Construction>, predicates: Predicates) {
  return (plan: RolePlan): Array<string> =>
    list.map(({ state }) => state).filter((state) => predicates[state]?.(plan) === true);
}

const anyFile = (plan: RolePlan, test: (file: RoleFile) => boolean): boolean =>
  plan.files.some(test);
const plainRole = (file: RoleFile): boolean => !isTestFile(file) && !isDocFile(file);
const flavorOf = (file: RoleFile) => splitFlavor(file.flavor);

// ---------------------------------------------------------------------------------------------
// Law: auth-permission follows the file's role.
// ---------------------------------------------------------------------------------------------

// Comment-only diffs in the line syntaxes the grammar renders: `//`, `#`, and `--`.
const COMMENT_EXTS = ["py", "sql", "dotenv"] as const;
const DOC_LINE_CASES = Object.entries(DOC_LINE_TIES) as Array<[Stem, string]>;
const STAR_CODE_CASES = Object.entries(STAR_CODE_REASONS) as Array<[Stem, string]>;

const AUTH_CASES: ReadonlyArray<Construction> = [
  ...TEST_PREFIXES.map((prefix) => ({
    state: `auth skipped in test dir ${prefix}`,
    plan: one({ prefix, area: "auth" }),
  })),
  ...TEST_FLAVORS.map((flavor) => ({
    state: `auth skipped for test naming ${flavor}`,
    plan: one({ area: "auth", flavor }),
  })),
  ...DOC_EXTS.map((ext) => ({
    state: `auth skipped for doc ext ${ext}`,
    plan: one({ area: "auth", flavor: `${ext}:plain` }),
  })),
  { state: "auth fires in docs dir", plan: one({ prefix: "docs", area: "auth" }) },
  { state: "auth fires for backslash path", plan: one({ area: "auth", sep: "\\" }) },
  {
    state: "auth skipped in backslash test dir",
    plan: one({ prefix: "tests", area: "auth", sep: "\\" }),
  },
  { state: "auth fires for keyword stem", plan: one({ stem: "security" }) },
  ...(["added", "modified", "deleted"] as const).map((status) => ({
    state: `auth skipped for comment-only ${status}`,
    plan: one({ area: "auth", content: "comment", status }),
  })),
  ...COMMENT_EXTS.map((ext) => ({
    state: `auth skipped for ${ext} comments`,
    plan: one({ area: "auth", content: "comment", flavor: `${ext}:plain` }),
  })),
  {
    state: "auth skipped for removed dash comments",
    plan: one({ area: "auth", content: "comment", flavor: "sql:plain", status: "deleted" }),
  },
  ...DOC_LINE_CASES.map(([stem, tie]) => ({
    state: `auth skipped for comment lines tied by ${tie}`,
    plan: one({ area: "auth", content: "doc-line", stem }),
  })),
  ...STAR_CODE_CASES.map(([stem, reason]) => ({
    state: `auth fires for star lines: ${reason}`,
    plan: one({ area: "auth", content: "star-code", stem }),
  })),
  {
    state: "auth fires for star lines without block comments",
    plan: one({ area: "auth", content: "doc-line", flavor: "py:plain" }),
  },
  { state: "auth fires for mixed diff", plan: one({ area: "auth", content: "mixed" }) },
  { state: "auth fires for context-only hunk", plan: one({ area: "auth", content: "context" }) },
  { state: "auth fires without patch", plan: one({ area: "auth", content: "none" }) },
  { state: "auth paths fire for test", plan: one({ area: "guarded", flavor: "ts:dot-test" }) },
  { state: "auth paths fire for doc", plan: one({ area: "guarded", flavor: "md:plain" }) },
  { state: "auth paths fire for comment-only", plan: one({ area: "guarded", content: "comment" }) },
];

const keywordFile = (file: RoleFile): boolean => hasAuthKeyword(file) && file.area !== "guarded";
const firingKeyword = (file: RoleFile): boolean =>
  keywordFile(file) && plainRole(file) && !isCommentOnly(file);
const skippedComment = (file: RoleFile): boolean =>
  keywordFile(file) && plainRole(file) && isCommentOnly(file);

const AUTH_PREDICATES: Predicates = {
  ...Object.fromEntries(
    TEST_PREFIXES.map((prefix) => [
      `auth skipped in test dir ${prefix}`,
      (plan: RolePlan) => anyFile(plan, (f) => keywordFile(f) && f.prefix === prefix),
    ]),
  ),
  ...Object.fromEntries(
    TEST_FLAVORS.map((flavor) => [
      `auth skipped for test naming ${flavor}`,
      (plan: RolePlan) => anyFile(plan, (f) => keywordFile(f) && f.flavor === flavor),
    ]),
  ),
  ...Object.fromEntries(
    DOC_EXTS.map((ext) => [
      `auth skipped for doc ext ${ext}`,
      (plan: RolePlan) => anyFile(plan, (f) => keywordFile(f) && flavorOf(f).ext === ext),
    ]),
  ),
  "auth fires in docs dir": (plan) => anyFile(plan, (f) => firingKeyword(f) && f.prefix === "docs"),
  "auth fires for backslash path": (plan) =>
    anyFile(plan, (f) => firingKeyword(f) && f.sep === "\\"),
  "auth skipped in backslash test dir": (plan) =>
    anyFile(plan, (f) => keywordFile(f) && isTestFile(f) && f.sep === "\\"),
  "auth fires for keyword stem": (plan) =>
    anyFile(plan, (f) => firingKeyword(f) && f.area !== "auth"),
  ...Object.fromEntries(
    (["added", "modified", "deleted"] as const).map((status) => [
      `auth skipped for comment-only ${status}`,
      (plan: RolePlan) => anyFile(plan, (f) => skippedComment(f) && f.status === status),
    ]),
  ),
  ...Object.fromEntries(
    COMMENT_EXTS.map((ext) => [
      `auth skipped for ${ext} comments`,
      (plan: RolePlan) => anyFile(plan, (f) => skippedComment(f) && flavorOf(f).ext === ext),
    ]),
  ),
  "auth skipped for removed dash comments": (plan) =>
    anyFile(plan, (f) => skippedComment(f) && flavorOf(f).ext === "sql" && f.status === "deleted"),
  ...Object.fromEntries(
    DOC_LINE_CASES.map(([stem, tie]) => [
      `auth skipped for comment lines tied by ${tie}`,
      (plan: RolePlan) =>
        anyFile(plan, (f) => skippedComment(f) && f.content === "doc-line" && f.stem === stem),
    ]),
  ),
  ...Object.fromEntries(
    STAR_CODE_CASES.map(([stem, reason]) => [
      `auth fires for star lines: ${reason}`,
      (plan: RolePlan) =>
        anyFile(
          plan,
          (f) =>
            firingKeyword(f) &&
            f.content === "star-code" &&
            f.stem === stem &&
            flavorOf(f).ext === "ts",
        ),
    ]),
  ),
  "auth fires for star lines without block comments": (plan) =>
    anyFile(plan, (f) => firingKeyword(f) && f.content === "doc-line" && flavorOf(f).ext === "py"),
  "auth fires for mixed diff": (plan) =>
    anyFile(plan, (f) => firingKeyword(f) && f.content === "mixed"),
  "auth fires for context-only hunk": (plan) =>
    anyFile(plan, (f) => firingKeyword(f) && f.content === "context"),
  "auth fires without patch": (plan) =>
    anyFile(plan, (f) => firingKeyword(f) && f.content === "none"),
  "auth paths fire for test": (plan) => anyFile(plan, (f) => f.area === "guarded" && isTestFile(f)),
  "auth paths fire for doc": (plan) => anyFile(plan, (f) => f.area === "guarded" && isDocFile(f)),
  "auth paths fire for comment-only": (plan) =>
    anyFile(plan, (f) => f.area === "guarded" && isCommentOnly(f)),
};

oracleProperty({
  id: "auth-permission-follows-file-role",
  owns: ["src/core/analyze/analyze-pr.ts"],
  law: {
    statement:
      "For every PR, the built-in auth keyword rule raises auth-permission only for a file that is neither a test nor a doc and whose diff is not comment-only in the file's own comment syntax, while a risk.authPaths match raises it for any file. In a language with /* */ comments, a run of consecutive lines starting with `*` counts as comment when it reaches the comment's opening or closing line within the hunk, or fills the whole hunk.",
    authority: AUTHORITY_AUTH,
    limits: ROLE_LIMITS,
  },
  histories: {
    arbitrary: rolePlanArbitrary,
    runs: 100,
    fixedSeeds: [42],
    states: AUTH_CASES.map((c) => c.state),
    constructed: constructed(AUTH_CASES, AUTH_PREDICATES),
  },
  model: (plan) => expectedRisks(plan),
  reached: reachedFrom(AUTH_CASES, AUTH_PREDICATES),
  driver: driveAnalyze,
  check: (_plan, observations, expected) =>
    checkKind("auth-permission", "auth-permission-follows-file-role", observations, expected),
  calibrations: [
    {
      name: "rejects auth-permission on a TypeScript test file",
      law: "auth-permission-follows-file-role",
      history: { constructed: "auth skipped for test naming ts:dot-test" },
      driver: (plan, observe) => {
        const path = renderPath(plan.files[0] as RoleFile);
        observe("risks", [
          {
            kind: "auth-permission",
            severity: "high",
            path,
            evidence: [path],
          },
        ]);
      },
    },
    {
      name: "rejects auth-permission on an edit inside an unchanged block comment",
      law: "auth-permission-follows-file-role",
      history: { constructed: "auth skipped for comment lines tied by opening line" },
      driver: (plan, observe) => {
        const path = renderPath(plan.files[0] as RoleFile);
        observe("risks", [
          {
            kind: "auth-permission",
            severity: "high",
            path,
            evidence: [path],
          },
        ]);
      },
    },
    {
      name: "rejects a missing auth-permission for star lines between code lines",
      law: "auth-permission-follows-file-role",
      history: { constructed: "auth fires for star lines: between code lines" },
      driver: (_plan, observe) => {
        observe("risks", []);
      },
    },
    {
      name: "rejects a missing auth-permission when a comment sits beside code",
      law: "auth-permission-follows-file-role",
      history: { constructed: "auth fires for mixed diff" },
      driver: (_plan, observe) => {
        observe("risks", []);
      },
    },
  ],
});

// ---------------------------------------------------------------------------------------------
// Law: config-env follows the file's role and its added environment references.
// ---------------------------------------------------------------------------------------------

const CONFIG_CASES: ReadonlyArray<Construction> = [
  { state: "config dir alone silent", plan: one({ area: "config" }) },
  {
    state: "config dir alone silent for data",
    plan: one({ area: "config", flavor: "json:plain" }),
  },
  { state: "env reference fires in config dir", plan: one({ area: "config", content: "env" }) },
  { state: "config dir skipped for test", plan: one({ prefix: "tests", area: "config" }) },
  { state: "config dir skipped for doc", plan: one({ area: "config", flavor: "md:plain" }) },
  ...(["ts", "py"] as const).map((ext) => ({
    state: `env reference fires in ${ext}`,
    plan: one({ content: "env", flavor: `${ext}:plain` }),
  })),
  {
    state: "env reference skipped for test",
    plan: one({ content: "env", flavor: "ts:dot-test" }),
  },
  { state: "env reference skipped for doc", plan: one({ content: "env", flavor: "md:plain" }) },
  { state: "env reference fires in docs dir", plan: one({ prefix: "docs", content: "env" }) },
  { state: "env reference removed only", plan: one({ content: "env", status: "deleted" }) },
  { state: "dotenv fires for code role", plan: one({ flavor: "dotenv:plain" }) },
  { state: "dotenv fires in test dir", plan: one({ prefix: "tests", flavor: "dotenv:plain" }) },
  { state: "dotenv fires with test name", plan: one({ flavor: "dotenv:dot-test" }) },
  { state: "dotenv fires in docs dir", plan: one({ prefix: "docs", flavor: "dotenv:plain" }) },
];

const isDotenv = isDotenvFile;
const configAlone = (f: RoleFile): boolean =>
  f.area === "config" && plainRole(f) && !isDotenv(f) && f.content !== "env";

const CONFIG_PREDICATES: Predicates = {
  "config dir alone silent": (plan) => anyFile(plan, (f) => configAlone(f) && !isDataFile(f)),
  "config dir alone silent for data": (plan) =>
    anyFile(plan, (f) => configAlone(f) && isDataFile(f)),
  "env reference fires in config dir": (plan) =>
    anyFile(
      plan,
      (f) => f.area === "config" && plainRole(f) && f.content === "env" && f.status !== "deleted",
    ),
  "config dir skipped for test": (plan) =>
    anyFile(plan, (f) => f.area === "config" && isTestFile(f) && !isDotenv(f)),
  "config dir skipped for doc": (plan) =>
    anyFile(plan, (f) => f.area === "config" && !isTestFile(f) && isDocFile(f) && !isDotenv(f)),
  ...Object.fromEntries(
    (["ts", "py"] as const).map((ext) => [
      `env reference fires in ${ext}`,
      (plan: RolePlan) =>
        anyFile(
          plan,
          (f) =>
            f.content === "env" &&
            f.status !== "deleted" &&
            plainRole(f) &&
            flavorOf(f).ext === ext,
        ),
    ]),
  ),
  "env reference skipped for test": (plan) =>
    anyFile(
      plan,
      (f) => f.content === "env" && f.status !== "deleted" && isTestFile(f) && !isDotenv(f),
    ),
  "env reference skipped for doc": (plan) =>
    anyFile(
      plan,
      (f) =>
        f.content === "env" &&
        f.status !== "deleted" &&
        !isTestFile(f) &&
        isDocFile(f) &&
        !isDotenv(f),
    ),
  "env reference fires in docs dir": (plan) =>
    anyFile(
      plan,
      (f) =>
        f.content === "env" &&
        f.status !== "deleted" &&
        plainRole(f) &&
        !isDotenv(f) &&
        f.prefix === "docs",
    ),
  "env reference removed only": (plan) =>
    anyFile(
      plan,
      (f) => f.content === "env" && f.status === "deleted" && plainRole(f) && !isDotenv(f),
    ),
  "dotenv fires for code role": (plan) => anyFile(plan, (f) => isDotenv(f) && plainRole(f)),
  "dotenv fires in test dir": (plan) =>
    anyFile(plan, (f) => isDotenv(f) && TEST_PREFIXES.includes(f.prefix)),
  "dotenv fires with test name": (plan) =>
    anyFile(plan, (f) => isDotenv(f) && flavorOf(f).naming === "dot-test"),
  "dotenv fires in docs dir": (plan) => anyFile(plan, (f) => isDotenv(f) && f.prefix === "docs"),
};

oracleProperty({
  id: "config-env-follows-file-role",
  owns: ["src/core/analyze/analyze-pr.ts"],
  law: {
    statement:
      "For every PR, config-env is raised for a .env file whatever its role, and for any other file iff it is neither a test nor a doc and its diff adds an environment reference; a config/ directory alone never raises it.",
    authority: AUTHORITY_CONFIG,
    limits: `${ROLE_LIMITS} A bare .env name is judged by the analyze-pr oracle.`,
  },
  histories: {
    arbitrary: rolePlanArbitrary,
    runs: 100,
    fixedSeeds: [42],
    states: CONFIG_CASES.map((c) => c.state),
    constructed: constructed(CONFIG_CASES, CONFIG_PREDICATES),
  },
  model: (plan) => expectedRisks(plan),
  reached: reachedFrom(CONFIG_CASES, CONFIG_PREDICATES),
  driver: driveAnalyze,
  check: (_plan, observations, expected) =>
    checkKind("config-env", "config-env-follows-file-role", observations, expected),
  calibrations: [
    {
      name: "rejects config-env raised by a config/ directory alone",
      law: "config-env-follows-file-role",
      history: { constructed: "config dir alone silent" },
      driver: (plan, observe) => {
        const path = renderPath(plan.files[0] as RoleFile);
        observe("risks", [
          {
            kind: "config-env",
            severity: "medium",
            path,
            subject: "environment",
            evidence: [path],
          },
        ]);
      },
    },
    {
      name: "rejects config-env on a test under config/",
      law: "config-env-follows-file-role",
      history: { constructed: "config dir skipped for test" },
      driver: (plan, observe) => {
        const path = renderPath(plan.files[0] as RoleFile);
        observe("risks", [
          {
            kind: "config-env",
            severity: "medium",
            path,
            subject: "environment",
            evidence: [path],
          },
        ]);
      },
    },
  ],
});

// ---------------------------------------------------------------------------------------------
// Law: db-migration follows the file's role.
// ---------------------------------------------------------------------------------------------

const DB_CASES: ReadonlyArray<Construction> = [
  { state: "sql file fires", plan: one({ flavor: "sql:plain" }) },
  { state: "migrations dir fires", plan: one({ area: "migrations" }) },
  { state: "migrate dir fires", plan: one({ area: "migrate" }) },
  { state: "sql test naming skipped", plan: one({ flavor: "sql:dot-test" }) },
  {
    state: "sql in test dir skipped",
    plan: one({ prefix: "tests", area: "migrations", flavor: "sql:plain" }),
  },
  { state: "migration doc skipped", plan: one({ area: "migrations", flavor: "md:plain" }) },
  {
    state: "migration comment-only fires",
    plan: one({ area: "migrations", content: "comment", flavor: "sql:plain" }),
  },
  {
    state: "migration fires in docs dir",
    plan: one({ prefix: "docs", area: "migrations", flavor: "sql:plain" }),
  },
];

const isMigrationCandidate = (f: RoleFile): boolean =>
  f.area === "migrations" || f.area === "migrate" || flavorOf(f).ext === "sql";

const DB_PREDICATES: Predicates = {
  "sql file fires": (plan) =>
    anyFile(
      plan,
      (f) =>
        flavorOf(f).ext === "sql" &&
        f.area !== "migrations" &&
        f.area !== "migrate" &&
        plainRole(f),
    ),
  "migrations dir fires": (plan) => anyFile(plan, (f) => f.area === "migrations" && plainRole(f)),
  "migrate dir fires": (plan) => anyFile(plan, (f) => f.area === "migrate" && plainRole(f)),
  "sql test naming skipped": (plan) =>
    anyFile(plan, (f) => flavorOf(f).ext === "sql" && isTestFlavor(f.flavor)),
  "sql in test dir skipped": (plan) =>
    anyFile(plan, (f) => isMigrationCandidate(f) && TEST_PREFIXES.includes(f.prefix)),
  "migration doc skipped": (plan) =>
    anyFile(plan, (f) => isMigrationCandidate(f) && !isTestFile(f) && isDocFile(f)),
  "migration comment-only fires": (plan) =>
    anyFile(plan, (f) => isMigrationCandidate(f) && plainRole(f) && isCommentOnly(f)),
  "migration fires in docs dir": (plan) =>
    anyFile(plan, (f) => isMigrationCandidate(f) && plainRole(f) && f.prefix === "docs"),
};

oracleProperty({
  id: "db-migration-follows-file-role",
  owns: ["src/core/analyze/analyze-pr.ts"],
  law: {
    statement:
      "For every PR, db-migration is raised only for migration paths and SQL files that are neither tests nor docs, including comment-only edits.",
    authority: AUTHORITY_DB,
    limits: `${ROLE_LIMITS} schema.prisma is judged by the analyze-pr oracle.`,
  },
  histories: {
    arbitrary: rolePlanArbitrary,
    runs: 100,
    fixedSeeds: [42],
    states: DB_CASES.map((c) => c.state),
    constructed: constructed(DB_CASES, DB_PREDICATES),
  },
  model: (plan) => expectedRisks(plan),
  reached: reachedFrom(DB_CASES, DB_PREDICATES),
  driver: driveAnalyze,
  check: (_plan, observations, expected) =>
    checkKind("db-migration", "db-migration-follows-file-role", observations, expected),
  calibrations: [
    {
      name: "rejects db-migration on a SQL test",
      law: "db-migration-follows-file-role",
      history: { constructed: "sql test naming skipped" },
      driver: (plan, observe) => {
        const path = renderPath(plan.files[0] as RoleFile);
        observe("risks", [
          {
            kind: "db-migration",
            severity: "high",
            path,
            evidence: [path],
          },
        ]);
      },
    },
  ],
});

// ---------------------------------------------------------------------------------------------
// Law: test-insufficient counts only code files.
// ---------------------------------------------------------------------------------------------

const code25 = { additions: 25, deletions: 0 } as const;
const code40 = { additions: 40, deletions: 0 } as const;
const INSUFFICIENT_CASES: ReadonlyArray<Construction> = [
  { state: "code at 50 fires", plan: many({ ...code25 }, { ...code25, stem: "latest" }) },
  {
    state: "code at 49 silent",
    plan: many({ ...code25 }, { additions: 24, deletions: 0, stem: "latest" }),
  },
  {
    state: "test file silences",
    plan: many({ ...code25 }, { ...code25, stem: "latest" }, { flavor: "ts:dot-test" }),
  },
  {
    state: "backslash test dir silences",
    plan: many({ ...code25 }, { ...code25, stem: "latest" }, { prefix: "tests", sep: "\\" }),
  },
  ...[...DOC_EXTS, ...DATA_EXTS].map((ext) => ({
    state: `non-code ext ${ext} not counted`,
    plan: many({ ...code40 }, { ...code40, flavor: `${ext}:plain` }),
  })),
  { state: "rust not counted", plan: many({ ...code40 }, { ...code40, flavor: "rs:plain" }) },
  { state: "rust alone silent", plan: one({ additions: 40, deletions: 20, flavor: "rs:plain" }) },
  {
    state: "rust not cited",
    plan: many({ ...code25 }, { ...code25, stem: "latest" }, { flavor: "rs:plain" }),
  },
  { state: "code in docs dir counted", plan: many({ ...code25 }, { ...code25, prefix: "docs" }) },
  {
    state: "test in docs dir silences",
    plan: many(
      { ...code25 },
      { ...code25, stem: "latest" },
      { prefix: "docs", flavor: "ts:dot-test" },
    ),
  },
  {
    state: "github dir not counted",
    plan: many({ ...code40 }, { ...code40, area: "github-scripts" }),
  },
  ...(["fixtures", "mocks"] as const).map((area) => ({
    state: `noise area ${area} not counted`,
    plan: many({ ...code40 }, { ...code40, area }),
  })),
  ...(
    [
      ["doc in test dir", { prefix: "tests", flavor: "md:plain" }],
      ["data in testdata dir", { prefix: "testdata", flavor: "json:plain" }],
      ["code in testdata dir", { prefix: "testdata", flavor: "ts:plain" }],
      ["dotenv test name", { flavor: "dotenv:dot-test" }],
      ["noise test name", { area: "fixtures", flavor: "ts:dot-test" }],
    ] as const
  ).map(([label, file]) => ({
    state: `${label} does not silence`,
    plan: many({ ...code25 }, { ...code25, stem: "latest" }, file),
  })),
  {
    state: "evidence cites code only",
    plan: many({ ...code25 }, { ...code25, stem: "latest" }, { flavor: "md:plain" }),
  },
];

const codeLines = (plan: RolePlan): number =>
  plan.files.filter(isCountedCodeFile).reduce((sum, f) => sum + f.additions + f.deletions, 0);
const noTests = (plan: RolePlan): boolean =>
  !plan.files.some((f) => isTestCodeFile(f) && !isNoiseFile(f));
const nonCodeTipsOver = (plan: RolePlan, test: (f: RoleFile) => boolean): boolean =>
  noTests(plan) &&
  codeLines(plan) < 50 &&
  codeLines(plan) +
    plan.files
      .filter((f) => !isCountedCodeFile(f) && test(f))
      .reduce((s, f) => s + f.additions + f.deletions, 0) >=
    50;
const firesWith = (plan: RolePlan, test: (f: RoleFile) => boolean): boolean =>
  noTests(plan) && codeLines(plan) >= 50 && plan.files.some(test);
const isRustCode = (f: RoleFile): boolean => isCodeFile(f) && !isCountedCodeFile(f);

const INSUFFICIENT_PREDICATES: Predicates = {
  "code at 50 fires": (plan) => noTests(plan) && codeLines(plan) === 50,
  "code at 49 silent": (plan) => noTests(plan) && codeLines(plan) === 49,
  "test file silences": (plan) => !noTests(plan) && codeLines(plan) >= 50,
  "backslash test dir silences": (plan) =>
    codeLines(plan) >= 50 &&
    plan.files.some((f) => isTestCodeFile(f) && !isNoiseFile(f) && f.sep === "\\"),
  ...Object.fromEntries(
    [...DOC_EXTS, ...DATA_EXTS].map((ext) => [
      `non-code ext ${ext} not counted`,
      (plan: RolePlan) => nonCodeTipsOver(plan, (f) => flavorOf(f).ext === ext),
    ]),
  ),
  "rust not counted": (plan) => codeLines(plan) > 0 && nonCodeTipsOver(plan, isRustCode),
  "rust alone silent": (plan) => codeLines(plan) === 0 && nonCodeTipsOver(plan, isRustCode),
  "rust not cited": (plan) => firesWith(plan, isRustCode),
  "code in docs dir counted": (plan) =>
    noTests(plan) &&
    codeLines(plan) >= 50 &&
    codeLines({ ...plan, files: plan.files.filter((f) => f.prefix !== "docs") }) < 50,
  "test in docs dir silences": (plan) =>
    codeLines(plan) >= 50 &&
    plan.files.some((f) => isTestCodeFile(f) && !isNoiseFile(f) && f.prefix === "docs"),
  "github dir not counted": (plan) => nonCodeTipsOver(plan, (f) => f.area.startsWith("github-")),
  ...Object.fromEntries(
    (["fixtures", "mocks"] as const).map((area) => [
      `noise area ${area} not counted`,
      (plan: RolePlan) => nonCodeTipsOver(plan, (f) => f.area === area),
    ]),
  ),
  "doc in test dir does not silence": (plan) =>
    firesWith(plan, (f) => isTestFile(f) && isDocFile(f)),
  "data in testdata dir does not silence": (plan) =>
    firesWith(plan, (f) => isTestFile(f) && isDataFile(f) && f.prefix === "testdata"),
  "code in testdata dir does not silence": (plan) =>
    firesWith(plan, (f) => f.prefix === "testdata" && !isDataFile(f) && !isDocFile(f)),
  "noise test name does not silence": (plan) =>
    firesWith(plan, (f) => isNoiseFile(f) && isTestFile(f)),
  "dotenv test name does not silence": (plan) =>
    firesWith(plan, (f) => isDotenv(f) && flavorOf(f).naming === "dot-test"),
  "evidence cites code only": (plan) => firesWith(plan, (f) => !isCountedCodeFile(f)),
};

oracleProperty({
  id: "test-insufficient-counts-code-files",
  owns: ["src/core/analyze/analyze-pr.ts"],
  law: {
    statement:
      "For every PR, test-insufficient fires iff the included code files (not tests, docs, data files including .env, .github/**, noise, or Rust files, whose inline tests a path cannot show) change at least 50 lines and no included test file holding test code (not a doc, a data file, or under testdata/) changed, and it cites only those code files.",
    authority: AUTHORITY_INSUFFICIENT,
    limits: ROLE_LIMITS,
  },
  histories: {
    arbitrary: rolePlanArbitrary,
    runs: 100,
    fixedSeeds: [42],
    states: INSUFFICIENT_CASES.map((c) => c.state),
    constructed: constructed(INSUFFICIENT_CASES, INSUFFICIENT_PREDICATES),
  },
  model: (plan) => expectedRisks(plan),
  reached: reachedFrom(INSUFFICIENT_CASES, INSUFFICIENT_PREDICATES),
  driver: driveAnalyze,
  check: (_plan, observations, expected) =>
    checkKind("test-insufficient", "test-insufficient-counts-code-files", observations, expected),
  calibrations: [
    {
      name: "rejects counting Rust lines",
      law: "test-insufficient-counts-code-files",
      history: { constructed: "rust alone silent" },
      driver: (plan, observe) => {
        observe("risks", [
          {
            kind: "test-insufficient",
            severity: "medium",
            changedLines: 60,
            evidence: plan.files.map(renderPath).sort(),
          },
        ]);
      },
    },
    {
      name: "rejects counting README lines as code",
      law: "test-insufficient-counts-code-files",
      history: { constructed: "non-code ext md not counted" },
      driver: (plan, observe) => {
        observe("risks", [
          {
            kind: "test-insufficient",
            severity: "medium",
            changedLines: 80,
            evidence: plan.files.map(renderPath).sort(),
          },
        ]);
      },
    },
  ],
});

// ---------------------------------------------------------------------------------------------
// Law: test-deletion is downgraded when its implementation is deleted with it.
// ---------------------------------------------------------------------------------------------

const gone = { status: "deleted" } as const;
const DELETION_CASES: ReadonlyArray<Construction> = [
  { state: "lone test deletion high", plan: one({ flavor: "ts:dot-test", ...gone }) },
  ...(
    [
      ["ts:dot-test", "ts:plain"],
      ["sql:dot-test", "sql:plain"],
    ] as const
  ).map(([test, impl]) => ({
    state: `paired deletion low ${test} with ${impl}`,
    plan: many({ flavor: test, ...gone }, { flavor: impl, ...gone }),
  })),
  {
    state: "paired deletion in test dir low",
    plan: many({ prefix: "tests", flavor: "py:plain", ...gone }, { flavor: "py:plain", ...gone }),
  },
  {
    state: "paired backslash deletion low",
    plan: many(
      { prefix: "tests", flavor: "ts:dot-test", sep: "\\", ...gone },
      { sep: "\\", ...gone },
    ),
  },
  {
    state: "test in docs dir deletion high",
    plan: one({ prefix: "docs", flavor: "ts:dot-test", ...gone }),
  },
  {
    state: "paired implementation in docs dir low",
    plan: many({ flavor: "ts:dot-test", ...gone }, { prefix: "docs", ...gone }),
  },
  {
    state: "two implementations listed",
    plan: many(
      { flavor: "ts:dot-test", ...gone },
      { flavor: "ts:plain", ...gone },
      { flavor: "sql:plain", ...gone },
    ),
  },
  ...(
    [
      ["doc", { flavor: "md:plain" }],
      ["data", { flavor: "json:plain" }],
      ["github", { area: "github-scripts" }],
      ["fixture", { area: "fixtures" }],
      ["mock", { area: "mocks" }],
    ] as const
  ).map(([label, file]) => ({
    state: `${label} namesake keeps high`,
    plan: many({ flavor: "ts:dot-test", ...gone }, { ...file, ...gone }),
  })),
  {
    state: "modified implementation keeps high",
    plan: many({ flavor: "ts:dot-test", ...gone }, { flavor: "ts:plain", status: "modified" }),
  },
  {
    state: "other subject keeps high",
    plan: many({ flavor: "ts:dot-test", ...gone }, { stem: "latest", ...gone }),
  },
  {
    state: "deleted test namesake keeps high",
    plan: many({ flavor: "ts:dot-test", ...gone }, { flavor: "sql:dot-test", ...gone }),
  },
  ...(
    [
      ["doc in test dir", { prefix: "tests", flavor: "md:plain" }],
      ["data in testdata dir", { prefix: "testdata", flavor: "json:plain" }],
      ["code in testdata dir", { prefix: "testdata", flavor: "ts:plain" }],
      ["dotenv test name", { flavor: "dotenv:dot-test" }],
      ["noise test name", { area: "fixtures", flavor: "ts:dot-test" }],
    ] as const
  ).map(([label, file]) => ({
    state: `${label} deletion silent`,
    plan: many({ ...file, ...gone }, { ...file, prefix: "", flavor: "ts:plain", ...gone }),
  })),
];

const deletedTests = (plan: RolePlan): Array<RoleFile> =>
  plan.files.filter((f) => isTestCodeFile(f) && !isNoiseFile(f) && f.status === "deleted");
const namesakes = (
  plan: RolePlan,
  test: RoleFile,
  keep: (f: RoleFile) => boolean,
): Array<RoleFile> =>
  plan.files.filter((f) => f !== test && keep(f) && subjectOf(f) === subjectOf(test));
const pairedImpls = (plan: RolePlan, test: RoleFile): Array<RoleFile> =>
  namesakes(plan, test, (f) => f.status === "deleted" && isCodeFile(f));
const unpaired = (plan: RolePlan, test: (t: RoleFile) => boolean): boolean =>
  deletedTests(plan).some((t) => test(t) && pairedImpls(plan, t).length === 0);
const keepsHighBeside = (plan: RolePlan, other: (f: RoleFile) => boolean): boolean =>
  deletedTests(plan).some(
    (t) => pairedImpls(plan, t).length === 0 && namesakes(plan, t, other).length > 0,
  );
const silentDeletion = (plan: RolePlan, test: (f: RoleFile) => boolean): boolean =>
  plan.files.some(
    (f) =>
      f.status === "deleted" && isTestFile(f) && (!isTestCodeFile(f) || isNoiseFile(f)) && test(f),
  );

const DELETION_PREDICATES: Predicates = {
  "lone test deletion high": (plan) =>
    deletedTests(plan).some((t) => namesakes(plan, t, () => true).length === 0),
  ...Object.fromEntries(
    (
      [
        ["ts:dot-test", "ts:plain"],
        ["sql:dot-test", "sql:plain"],
      ] as const
    ).map(([test, impl]) => [
      `paired deletion low ${test} with ${impl}`,
      (plan: RolePlan) =>
        deletedTests(plan).some(
          (t) => t.flavor === test && pairedImpls(plan, t).some((f) => f.flavor === impl),
        ),
    ]),
  ),
  "paired deletion in test dir low": (plan) =>
    deletedTests(plan).some(
      (t) => flavorOf(t).naming === "plain" && pairedImpls(plan, t).length > 0,
    ),
  "paired backslash deletion low": (plan) =>
    deletedTests(plan).some(
      (t) =>
        t.sep === "\\" &&
        t.prefix !== "" &&
        pairedImpls(plan, t).some((f) => f.sep === "\\" && f.prefix !== t.prefix),
    ),
  "test in docs dir deletion high": (plan) => unpaired(plan, (t) => t.prefix === "docs"),
  "paired implementation in docs dir low": (plan) =>
    deletedTests(plan).some((t) => pairedImpls(plan, t).some((f) => f.prefix === "docs")),
  "two implementations listed": (plan) =>
    deletedTests(plan).some((t) => pairedImpls(plan, t).length >= 2),
  "doc namesake keeps high": (plan) =>
    keepsHighBeside(plan, (f) => f.status === "deleted" && !isTestFile(f) && isDocFile(f)),
  "data namesake keeps high": (plan) =>
    keepsHighBeside(plan, (f) => f.status === "deleted" && plainRole(f) && isDataFile(f)),
  "github namesake keeps high": (plan) =>
    keepsHighBeside(
      plan,
      (f) => f.status === "deleted" && plainRole(f) && f.area.startsWith("github-"),
    ),
  "fixture namesake keeps high": (plan) =>
    keepsHighBeside(plan, (f) => f.status === "deleted" && f.area === "fixtures"),
  "mock namesake keeps high": (plan) =>
    keepsHighBeside(plan, (f) => f.status === "deleted" && f.area === "mocks"),
  "modified implementation keeps high": (plan) =>
    keepsHighBeside(plan, (f) => f.status !== "deleted" && isCodeFile(f)),
  "other subject keeps high": (plan) =>
    unpaired(plan, (t) =>
      plan.files.some(
        (f) => f.status === "deleted" && isCodeFile(f) && subjectOf(f) !== subjectOf(t),
      ),
    ),
  "deleted test namesake keeps high": (plan) =>
    keepsHighBeside(plan, (f) => f.status === "deleted" && isTestCodeFile(f)),
  "doc in test dir deletion silent": (plan) => silentDeletion(plan, (f) => isDocFile(f)),
  "data in testdata dir deletion silent": (plan) =>
    silentDeletion(plan, (f) => isDataFile(f) && f.prefix === "testdata"),
  "dotenv test name deletion silent": (plan) => silentDeletion(plan, isDotenv),
  "code in testdata dir deletion silent": (plan) =>
    silentDeletion(plan, (f) => f.prefix === "testdata" && !isDataFile(f) && !isDocFile(f)),
  "noise test name deletion silent": (plan) => silentDeletion(plan, isNoiseFile),
};

oracleProperty({
  id: "test-deletion-pairs-implementation",
  owns: ["src/core/analyze/analyze-pr.ts"],
  law: {
    statement:
      "For every deleted, included test file holding test code (not a doc, a data file, or under testdata/), test-deletion is low and carries the paths of the deleted implementations when an included code file with the same subject is deleted in the same PR, and high without any otherwise.",
    authority: AUTHORITY_DELETION,
    limits: `${ROLE_LIMITS} Pairing is by file name only.`,
  },
  histories: {
    arbitrary: rolePlanArbitrary,
    runs: 100,
    fixedSeeds: [42],
    states: DELETION_CASES.map((c) => c.state),
    constructed: constructed(DELETION_CASES, DELETION_PREDICATES),
  },
  model: (plan) => expectedRisks(plan),
  reached: reachedFrom(DELETION_CASES, DELETION_PREDICATES),
  driver: driveAnalyze,
  check: (_plan, observations, expected) =>
    checkKind("test-deletion", "test-deletion-pairs-implementation", observations, expected),
  calibrations: [
    {
      name: "rejects high severity when the implementation is deleted too",
      law: "test-deletion-pairs-implementation",
      history: { constructed: "paired deletion low ts:dot-test with ts:plain" },
      driver: (plan, observe) => {
        const path = renderPath(plan.files[0] as RoleFile);
        observe("risks", [
          {
            kind: "test-deletion",
            severity: "high",
            path,
            deletedImplementations: [],
            evidence: [path],
          },
        ]);
      },
    },
    {
      name: "rejects silence for a deleted test under docs/",
      law: "test-deletion-pairs-implementation",
      history: { constructed: "test in docs dir deletion high" },
      driver: (_plan, observe) => {
        observe("risks", []);
      },
    },
  ],
});

// ---------------------------------------------------------------------------------------------
// Laws: export changes and over-engineering skip test and doc files.
// ---------------------------------------------------------------------------------------------

interface ExportCase {
  state: string;
  set: { prefix: Prefix; flavor: string; change?: ExportChange; shape?: ExportPlan["shape"] };
}

const CHANGES: ReadonlyArray<ExportChange> = ["added", "modified", "deleted", "patch-only"];
const EXPORT_TEST_FLAVORS = EXPORT_FLAVORS.filter(isTestFlavor);
// A change the export diff reports by role: an added plain export.
const JUDGED = { change: "added", shape: "export" } as const;
const EXPORT_CASES: ReadonlyArray<ExportCase> = [
  ...EXPORT_TEST_FLAVORS.map((flavor) => ({
    state: `export skipped for test naming ${flavor}`,
    set: { prefix: "" as const, flavor, ...JUDGED },
  })),
  ...TEST_PREFIXES.map((prefix) => ({
    state: `export skipped in test dir ${prefix}`,
    set: { prefix, flavor: "py:plain", ...JUDGED },
  })),
  ...CHANGES.map((change) => ({
    state: `test file skipped when ${change}`,
    set: { prefix: "tests" as const, flavor: "ts:plain", change, shape: "export" as const },
  })),
  ...CHANGES.map((change) => ({
    state: `plain file judged when ${change}`,
    set: { prefix: "" as const, flavor: "ts:plain", change, shape: "export" as const },
  })),
  {
    state: "abstraction skipped in test file",
    set: { prefix: "tests", flavor: "ts:plain", change: "added", shape: "abstraction" },
  },
  {
    state: "abstraction judged in plain file",
    set: { prefix: "", flavor: "ts:plain", change: "added", shape: "abstraction" },
  },
  { state: "export flagged in plain file", set: { prefix: "", flavor: "py:plain", ...JUDGED } },
  ...CHANGES.map((change) => ({
    state: `doc skipped when ${change}`,
    set: { prefix: "" as const, flavor: "md:plain", change, shape: "export" as const },
  })),
  { state: "export judged in docs dir", set: { prefix: "docs", flavor: "ts:plain", ...JUDGED } },
];

// Over-engineering judges an abstraction in a file with head content, so only there does the role
// decide; a new export that nothing references is silent in any file.
const OVER_CASES: ReadonlyArray<ExportCase> = [
  {
    state: "abstraction skipped for test naming",
    set: { prefix: "", flavor: "ts:dot-test", change: "added", shape: "abstraction" },
  },
  ...TEST_PREFIXES.map((prefix) => ({
    state: `abstraction skipped in ${prefix}`,
    set: { prefix, flavor: "ts:plain", change: "added", shape: "abstraction" } as const,
  })),
  {
    state: "modified abstraction skipped in test file",
    set: { prefix: "tests", flavor: "ts:plain", change: "modified", shape: "abstraction" },
  },
  {
    state: "abstraction skipped for doc",
    set: { prefix: "", flavor: "md:plain", change: "added", shape: "abstraction" },
  },
  {
    state: "abstraction judged in docs dir",
    set: { prefix: "docs", flavor: "ts:plain", change: "added", shape: "abstraction" },
  },
  ...CHANGES.map((change) => ({
    state: `plain abstraction judged when ${change}`,
    set: { prefix: "", flavor: "ts:plain", change, shape: "abstraction" } as const,
  })),
  ...(["added", "modified"] as const).map((change) => ({
    state: `unused export silent when ${change}`,
    set: { prefix: "", flavor: "ts:plain", change, shape: "export" } as const,
  })),
];

function overReached(plan: ExportPlan): Array<string> {
  const { file, change } = plan;
  const test = isTestFile(file);
  const doc = isDocFile(file);
  const skipped = test || doc;
  const hasHead = change === "added" || change === "modified";
  if (!declaresAbstraction(plan)) {
    return !skipped && hasHead ? [`unused export silent when ${change}`] : [];
  }
  if (!skipped) {
    return [
      `plain abstraction judged when ${change}`,
      ...(hasHead && file.prefix === "docs" ? ["abstraction judged in docs dir"] : []),
    ];
  }
  if (!hasHead) return [];
  // A doc in a test directory is silent for two reasons, so it shows neither.
  if (doc) return test ? [] : ["abstraction skipped for doc"];
  return [
    ...(isTestFlavor(file.flavor) ? ["abstraction skipped for test naming"] : []),
    ...(TEST_PREFIXES.includes(file.prefix) ? [`abstraction skipped in ${file.prefix}`] : []),
    ...(change === "modified" && file.prefix === "tests"
      ? ["modified abstraction skipped in test file"]
      : []),
  ];
}

function exportReached(plan: ExportPlan): Array<string> {
  const { file, change } = plan;
  const test = isTestFile(file);
  // A doc in a test directory is silent for two reasons, so it shows neither.
  if (isDocFile(file)) {
    return test || declaresAbstraction(plan) ? [] : [`doc skipped when ${change}`];
  }
  const states: Array<string> = [];
  // Role states count only where the role decides: the export diff sees plain exports only.
  const judged = !declaresAbstraction(plan) && (change === "added" || change === "modified");
  if (judged && isTestFlavor(file.flavor)) {
    states.push(`export skipped for test naming ${file.flavor}`);
  }
  if (judged && TEST_PREFIXES.includes(file.prefix)) {
    states.push(`export skipped in test dir ${file.prefix}`);
  }
  states.push(test ? `test file skipped when ${change}` : `plain file judged when ${change}`);
  if (declaresAbstraction(plan) && (change === "added" || change === "modified")) {
    states.push(test ? "abstraction skipped in test file" : "abstraction judged in plain file");
  }
  if (judged && !test) {
    if (file.prefix === "") states.push("export flagged in plain file");
    if (file.prefix === "docs") states.push("export judged in docs dir");
  }
  return states;
}

const capitalized = (stem: string): string => `${stem.charAt(0).toUpperCase()}${stem.slice(1)}`;

// What over-engineering emits for a file that is neither a test nor a doc: only a file with its head
// content is judged, and only for an abstraction.
function overSignals(plan: ExportPlan): Array<ExpectedRisk> {
  if (plan.change === "deleted" || plan.change === "patch-only" || !declaresAbstraction(plan)) {
    return [];
  }
  const path = renderPath(plan.file);
  const { name } = renderExportSource(plan);
  return [
    {
      kind: "over-engineering",
      severity: "low",
      path,
      name,
      abstraction: "interface",
      implementation: { path, name: `${capitalized(plan.file.stem)}Impl` },
      evidence: [path],
    },
  ];
}

type ExportChanges = NonNullable<FactFile["exportChanges"]>;

// What the source does to its file's exports, whatever the file's role. A deleted export is removed;
// any other change adds it. The abstraction is not exported.
function changedExports(plan: ExportPlan): ExportChanges | null {
  if (declaresAbstraction(plan)) return null;
  const { name } = renderExportSource(plan);
  return plan.change === "deleted"
    ? { removed: [name], changed: [], added: [] }
    : { removed: [], changed: [], added: [name] };
}

const hasSkippedRole = (plan: ExportPlan): boolean => isTestFile(plan.file) || isDocFile(plan.file);

function changedFile(plan: ExportPlan, path: string, content: string) {
  switch (plan.change) {
    case "added":
      return { path, status: "added" as const, headContent: content };
    case "modified":
      return { path, status: "modified" as const, baseContent: "", headContent: content };
    case "deleted":
      return { path, status: "deleted" as const, baseContent: content };
    case "patch-only": {
      const lines = content.trimEnd().split("\n");
      const patch = [`@@ -0,0 +1,${lines.length} @@`, ...lines.map((line) => `+${line}`)];
      return { path, status: "modified" as const, patch: patch.join("\n") };
    }
  }
}

async function driveExportChanges(
  plan: ExportPlan,
  observe: (checkpoint: string, value: unknown) => void,
): Promise<void> {
  const path = renderPath(plan.file);
  const changed = changedFile(plan, path, renderExportSource(plan).content);
  const pr: PrData = {
    ...toPr({ files: [] }),
    files: [
      {
        path,
        status: changed.status,
        additions: 1,
        deletions: 1,
        ...(changed.patch !== undefined ? { patch: changed.patch } : {}),
      },
    ],
  };
  try {
    const facts = await analyzePrDeep(pr, {
      parser,
      repoSnapshot: { trackedFiles: [], repoFiles: [], changedFilePairs: [changed] },
    });
    observe(
      "exportChanges",
      facts.files.map((file) => file.exportChanges ?? null),
    );
  } catch (error) {
    observe("threw", error instanceof Error ? `${error.name}: ${error.message}` : String(error));
  }
}

function driveOver(plan: ExportPlan, observe: (checkpoint: string, value: unknown) => void): void {
  const path = renderPath(plan.file);
  const { content } = renderExportSource(plan);
  const repoFiles = plan.change === "deleted" ? [] : [{ path, content }];
  try {
    observe(
      "risks",
      toObserved(
        detectOverEngineeringSignals(repoFiles, [changedFile(plan, path, content)], parser),
      ),
    );
  } catch (error) {
    observe("threw", error instanceof Error ? `${error.name}: ${error.message}` : String(error));
  }
}

const exportHistories = (cases: ReadonlyArray<ExportCase>) => ({
  arbitrary: exportPlanArbitrary,
  runs: 50,
  fixedSeeds: [42],
  states: cases.map((c) => c.state),
  // Each case sets the fields its state depends on; the stem and the rest come from the base.
  constructed: cases.map(({ state, set }) => ({
    name: state,
    enters: [state],
    build: (base: ExportPlan): ExportPlan => ({
      file: { ...base.file, prefix: set.prefix, flavor: set.flavor },
      change: set.change ?? base.change,
      shape: set.shape ?? base.shape,
    }),
  })),
});
const EXPORT_LIMITS =
  "One changed TS, Python, or Markdown file per history (added, modified, deleted, or patch-only) from representative roles (no root, tests/, testdata/, docs/; plain or *.test.* names); which paths take each role is checked by src/core/analyze/file-roles.test.ts; abstractions are TypeScript only, and Markdown files hold the same TypeScript.";

oracleProperty({
  id: "public-api-skips-test-files",
  owns: ["src/core/analyze/public-api.ts"],
  law: {
    statement:
      "For every changed file (added, modified, deleted, or patch-only), its export change is reported iff the file is neither a test nor a doc file.",
    authority: AUTHORITY_API,
    limits: EXPORT_LIMITS,
  },
  histories: exportHistories(EXPORT_CASES),
  model: (plan) => [hasSkippedRole(plan) ? null : changedExports(plan)],
  reached: exportReached,
  driver: driveExportChanges,
  check: (_plan, observations, expected) => {
    const law = "public-api-skips-test-files";
    const threw = observations.find((obs) => obs.checkpoint === "threw");
    if (threw !== undefined) {
      return violation("threw", `production threw: ${String(threw.value)}`, law, {
        actual: threw.value,
        expected: "no throw",
      });
    }
    const seen = observations.find((obs) => obs.checkpoint === "exportChanges")?.value;
    return (
      differs(
        "exportChanges",
        law,
        seen ?? "no observation",
        expected,
        "the file's export change differed from the role model",
      ) ?? pass
    );
  },
  calibrations: [
    {
      name: "rejects an export change on a TypeScript test",
      law: "public-api-skips-test-files",
      history: { constructed: "export skipped for test naming ts:dot-test" },
      driver: (plan, observe) => {
        observe("exportChanges", [changedExports(plan)]);
      },
    },
    {
      name: "rejects silence for a deleted plain file",
      law: "public-api-skips-test-files",
      history: { constructed: "plain file judged when deleted" },
      driver: (_plan, observe) => {
        observe("exportChanges", [null]);
      },
    },
    {
      name: "rejects silence for an export under docs/",
      law: "public-api-skips-test-files",
      history: { constructed: "export judged in docs dir" },
      driver: (_plan, observe) => {
        observe("exportChanges", [null]);
      },
    },
  ],
});

oracleProperty({
  id: "over-engineering-skips-test-files",
  owns: ["src/core/analyze/over-engineering.ts"],
  law: {
    statement:
      "For every changed file with head content, detectOverEngineeringSignals emits no over-engineering signal for a test or doc file, and for any other file emits the single-implementation signal for a new abstraction with one implementation.",
    authority: AUTHORITY_OVER,
    limits: EXPORT_LIMITS,
  },
  histories: exportHistories(OVER_CASES),
  model: (plan) => (hasSkippedRole(plan) ? [] : overSignals(plan)),
  reached: overReached,
  driver: driveOver,
  check: (_plan, observations, expected) =>
    checkKind("over-engineering", "over-engineering-skips-test-files", observations, expected),
  calibrations: [
    {
      name: "rejects a signal for a new export that nothing references",
      law: "over-engineering-skips-test-files",
      history: { constructed: "unused export silent when added" },
      driver: (plan, observe) => {
        const path = renderPath(plan.file);
        const { name } = renderExportSource(plan);
        observe("risks", [
          {
            kind: "over-engineering",
            severity: "low",
            path,
            name,
            abstraction: "interface",
            implementation: { path, name },
            evidence: [path],
          },
        ]);
      },
    },
    {
      name: "rejects a single-implementation signal for an abstraction in a test file",
      law: "over-engineering-skips-test-files",
      history: { constructed: "abstraction skipped in tests" },
      driver: (plan, observe) => {
        observe("risks", overSignals(plan));
      },
    },
  ],
});

// ---------------------------------------------------------------------------------------------
// Law: the verification files are the test files at head, by the same role rule.
// ---------------------------------------------------------------------------------------------

interface VerificationConstruction {
  state: string;
  plan: VerificationPlan;
}

const listed = (headOnly: Array<Partial<RoleFile>>, ...files: Array<Partial<RoleFile>>) => ({
  files: (files.length > 0 ? files : [{}]).map(roleFile),
  headOnly: headOnly.map(roleFile),
  hasListing: true,
  listsChangedFiles: true,
});

const VERIFICATION_CASES: ReadonlyArray<VerificationConstruction> = [
  { state: "untouched test at head listed", plan: listed([{ flavor: "ts:dot-test" }]) },
  {
    state: "test in docs dir listed",
    plan: listed([{ prefix: "docs", flavor: "ts:dot-test" }]),
  },
  { state: "untouched production file not listed", plan: listed([{ stem: "widget" }]) },
  {
    state: "changed test listed without a head listing",
    plan: { ...listed([], { flavor: "sql:dot-test" }), hasListing: false },
  },
  {
    state: "changed test missing from a truncated listing still listed",
    plan: {
      ...listed([{ stem: "latest", prefix: "tests", flavor: "py:plain" }], {
        flavor: "ts:dot-test",
      }),
      listsChangedFiles: false,
    },
  },
  {
    state: "changed test in the listing listed once",
    plan: listed([], { prefix: "tests", flavor: "ts:dot-test" }),
  },
  {
    state: "deleted test not listed",
    plan: listed([], { flavor: "ts:dot-test", status: "deleted" }),
  },
  { state: "doc in test dir not listed", plan: listed([{ prefix: "tests", flavor: "md:plain" }]) },
  {
    state: "data in test dir not listed",
    plan: listed([{ prefix: "tests", flavor: "json:plain" }]),
  },
  {
    state: "code in testdata dir not listed",
    plan: listed([{ prefix: "testdata", flavor: "ts:plain" }]),
  },
  {
    state: "test-named noise file listed",
    plan: listed([{ area: "fixtures", flavor: "ts:dot-test" }]),
  },
  {
    state: "backslash test path listed",
    plan: listed([{ prefix: "__tests__", flavor: "ts:plain", sep: "\\" }]),
  },
  {
    state: "support code in test dir not listed",
    plan: listed([{ prefix: "tests", flavor: "ts:plain" }]),
  },
  {
    state: "placeholder in test dir not listed",
    plan: listed([{ prefix: "tests", flavor: "dotfile:plain" }]),
  },
  {
    state: "conftest not listed",
    plan: listed([{ prefix: "tests", flavor: "py:conftest" }]),
  },
  {
    state: "snapshot of a test not listed",
    plan: listed([{ flavor: "snap:dot-test" }]),
  },
  {
    state: "code under snapshot dir not listed",
    plan: listed([{ prefix: "__tests__", area: "snapshots", flavor: "ts:plain" }]),
  },
  {
    state: "jest __tests__ file listed",
    plan: listed([{ prefix: "__tests__", area: "root", flavor: "js:plain" }]),
  },
  {
    state: "cargo integration test listed",
    plan: listed([{ prefix: "tests", area: "root", flavor: "rs:plain" }]),
  },
  {
    state: "nested rust file in tests not listed",
    plan: listed([{ prefix: "tests", flavor: "rs:plain" }]),
  },
  {
    state: "listing sorted in utf-16 order",
    // `.` sorts before `_` in UTF-16 order, and after it in ICU's collation.
    plan: listed([
      { prefix: "tests", flavor: "ts:dot-test" },
      { area: "mocks", flavor: "ts:dot-test" },
      { area: "github-scripts", flavor: "ts:dot-test" },
    ]),
  },
];

const atHead = (plan: VerificationPlan): Array<RoleFile> => [
  ...headListing(plan),
  ...plan.files.filter((f) => f.status !== "deleted"),
];
const headOnlyListed = (plan: VerificationPlan, test: (f: RoleFile) => boolean): boolean =>
  plan.hasListing && plan.headOnly.some(test);
const survivingChanged = (plan: VerificationPlan, test: (f: RoleFile) => boolean): boolean =>
  plan.files.some((f) => f.status !== "deleted" && test(f));
const notAtHead = (plan: VerificationPlan, file: RoleFile): boolean =>
  !headListing(plan).some((other) => renderPath(other) === renderPath(file));

// Test code (by the role rule of the test signals) that no runner collects.
const uncollectedTestCode = (f: RoleFile): boolean =>
  isTestCodeFile(f) && !isCollectedTestFile(f) && !isSnapshotFile(f);

const VERIFICATION_PREDICATES: Record<string, (plan: VerificationPlan) => boolean> = {
  "untouched test at head listed": (plan) => headOnlyListed(plan, isCollectedTestFile),
  "test in docs dir listed": (plan) =>
    atHead(plan).some((f) => f.prefix === "docs" && isCollectedTestFile(f)),
  "untouched production file not listed": (plan) => headOnlyListed(plan, isCodeFile),
  "changed test listed without a head listing": (plan) =>
    !plan.hasListing && survivingChanged(plan, isCollectedTestFile),
  "changed test missing from a truncated listing still listed": (plan) =>
    plan.hasListing && !plan.listsChangedFiles && survivingChanged(plan, isCollectedTestFile),
  "changed test in the listing listed once": (plan) =>
    plan.hasListing && plan.listsChangedFiles && survivingChanged(plan, isCollectedTestFile),
  "deleted test not listed": (plan) =>
    plan.files.some((f) => f.status === "deleted" && isCollectedTestFile(f) && notAtHead(plan, f)),
  "doc in test dir not listed": (plan) => atHead(plan).some((f) => isTestFile(f) && isDocFile(f)),
  "data in test dir not listed": (plan) =>
    atHead(plan).some((f) => isTestFile(f) && isDataFile(f) && !isDocFile(f)),
  "code in testdata dir not listed": (plan) =>
    atHead(plan).some((f) => f.prefix === "testdata" && !isDataFile(f) && !isDocFile(f)),
  "test-named noise file listed": (plan) =>
    atHead(plan).some((f) => isNoiseFile(f) && isCollectedTestFile(f)),
  "backslash test path listed": (plan) =>
    atHead(plan).some((f) => f.sep === "\\" && f.prefix !== "" && isCollectedTestFile(f)),
  "support code in test dir not listed": (plan) =>
    atHead(plan).some((f) => uncollectedTestCode(f) && splitFlavor(f.flavor).ext === "ts"),
  "placeholder in test dir not listed": (plan) =>
    atHead(plan).some((f) => uncollectedTestCode(f) && splitFlavor(f.flavor).ext === "dotfile"),
  "conftest not listed": (plan) =>
    atHead(plan).some((f) => uncollectedTestCode(f) && splitFlavor(f.flavor).naming === "conftest"),
  "snapshot of a test not listed": (plan) =>
    atHead(plan).some((f) => isSnapshotFile(f) && isTestFlavor(f.flavor)),
  "code under snapshot dir not listed": (plan) =>
    atHead(plan).some(
      (f) =>
        f.prefix === "__tests__" &&
        f.area === "snapshots" &&
        ["ts", "tsx", "js"].includes(splitFlavor(f.flavor).ext),
    ),
  "jest __tests__ file listed": (plan) =>
    atHead(plan).some(
      (f) => f.prefix === "__tests__" && isCollectedTestFile(f) && !isTestFlavor(f.flavor),
    ),
  "cargo integration test listed": (plan) =>
    atHead(plan).some((f) => splitFlavor(f.flavor).ext === "rs" && isCollectedTestFile(f)),
  "nested rust file in tests not listed": (plan) =>
    atHead(plan).some(
      (f) =>
        splitFlavor(f.flavor).ext === "rs" &&
        f.prefix === "tests" &&
        f.area !== "root" &&
        uncollectedTestCode(f),
    ),
  "listing sorted in utf-16 order": (plan) => {
    // Only a listing that a locale-aware sort would order differently tells the two apart.
    const paths = expectedVerificationFiles(plan);
    const byLocale = [...paths].sort((a, b) => a.localeCompare(b));
    return paths.some((path, index) => path !== byLocale[index]);
  },
};

function toPrWithListing(plan: VerificationPlan): PrData {
  return {
    ...toPr(plan),
    ...(plan.hasListing ? { headFiles: headListing(plan).map(renderPath) } : {}),
  };
}

oracleProperty({
  id: "verification-files-follow-file-role",
  owns: ["src/core/analyze/analyze-pr.ts"],
  law: {
    statement:
      "For every PR and head file listing, facts.verificationFiles lists once each, in UTF-16 order, every path in pr.headFiles or among the PR's files that are not deleted that its ecosystem's default test runner would collect: its file name carries a test marker (*.test.*, *_test.*, test_*.py, *Test.java, ...), or it is a JavaScript or TypeScript file under __tests__/, or a .rs file directly in a tests/ directory. It never lists a snapshot, a doc, a data file, a file under testdata/, or conftest.py.",
    authority: `docs/adr/0016-mapping-behavior-to-verification.md; Issue #45; Decision by Kei-naga (GitHub Kei-naga), 2026-12-17: a file the PR keeps counts even when the head listing is missing or truncated, and a deleted one does not; Issue #90; Decision by Kei-naga (GitHub Kei-naga), 2026-12-20: facts.verificationFiles holds only the files a default test runner collects, so test support code, placeholders, and snapshots in test directories are not verification evidence; ${DOC_DECISION}`,
    limits: `${ROLE_LIMITS} Collection follows each runner's default; a repository's own runner configuration (Jest testMatch, Cargo [[test]] targets, tests/<dir>/main.rs) is not read. Also drawn: __tests__/, files directly in a directory, __snapshots__/, .rs, .js, conftest.py, .gitkeep-style dotfiles, and .snap. Up to ${MAX_HEAD_ONLY_FILES} files at head besides the PR's own.`,
  },
  histories: {
    arbitrary: verificationPlanArbitrary,
    runs: 100,
    fixedSeeds: [42],
    states: VERIFICATION_CASES.map((c) => c.state),
    constructed: VERIFICATION_CASES.map(({ state, plan }) => ({
      name: state,
      enters: [state],
      build: (base: VerificationPlan): VerificationPlan => {
        const takenFiles = new Set(plan.files.map(pathKey));
        const takenHead = new Set(plan.headOnly.map(pathKey));
        const merged: VerificationPlan = {
          ...plan,
          files: [...plan.files, ...base.files.filter((f) => !takenFiles.has(pathKey(f)))].slice(
            0,
            MAX_FILES,
          ),
          headOnly: [
            ...plan.headOnly,
            ...base.headOnly.filter((f) => !takenHead.has(pathKey(f))),
          ].slice(0, MAX_HEAD_ONLY_FILES),
        };
        return VERIFICATION_PREDICATES[state]?.(merged) === true ? merged : plan;
      },
    })),
  },
  model: (plan) => expectedVerificationFiles(plan),
  reached: (plan) =>
    VERIFICATION_CASES.map(({ state }) => state).filter(
      (state) => VERIFICATION_PREDICATES[state]?.(plan) === true,
    ),
  driver: (plan, observe) => {
    try {
      const facts = analyzePr(toPrWithListing(plan));
      observe("verificationFiles", [...facts.verificationFiles]);
    } catch (error) {
      observe("threw", error instanceof Error ? `${error.name}: ${error.message}` : String(error));
    }
  },
  check: (_plan, observations, expected) => {
    const threw = observations.find((obs) => obs.checkpoint === "threw");
    if (threw !== undefined) {
      return violation(
        "threw",
        `production threw: ${String(threw.value)}`,
        "verification-files-follow-file-role",
        {
          actual: threw.value,
          expected: "no throw",
        },
      );
    }
    const found = observations.find((obs) => obs.checkpoint === "verificationFiles");
    return (
      differs(
        "verificationFiles",
        "verification-files-follow-file-role",
        found?.value,
        expected,
        "verification files differed from the role model",
      ) ?? pass
    );
  },
  calibrations: [
    {
      name: "rejects a production file at head listed as verification",
      law: "verification-files-follow-file-role",
      history: { constructed: "untouched production file not listed" },
      driver: (plan, observe) => {
        observe("verificationFiles", headListing(plan).map(renderPath).sort());
      },
    },
    {
      name: "rejects test support code listed by its directory alone",
      law: "verification-files-follow-file-role",
      history: { constructed: "support code in test dir not listed" },
      driver: (plan, observe) => {
        observe(
          "verificationFiles",
          [...new Set(atHead(plan).filter(isTestCodeFile).map(renderPath))].sort(),
        );
      },
    },
    {
      name: "rejects a snapshot listed for its test name",
      law: "verification-files-follow-file-role",
      history: { constructed: "snapshot of a test not listed" },
      driver: (plan, observe) => {
        const snapshots = atHead(plan).filter(isSnapshotFile).map(renderPath);
        observe("verificationFiles", [...expectedVerificationFiles(plan), ...snapshots].sort());
      },
    },
    {
      name: "rejects dropping a file Jest collects from __tests__",
      law: "verification-files-follow-file-role",
      history: { constructed: "jest __tests__ file listed" },
      driver: (_plan, observe) => {
        observe("verificationFiles", []);
      },
    },
    {
      name: "rejects dropping a test under docs/",
      law: "verification-files-follow-file-role",
      history: { constructed: "test in docs dir listed" },
      driver: (_plan, observe) => {
        observe("verificationFiles", []);
      },
    },
    {
      name: "rejects dropping a changed test when the listing is missing",
      law: "verification-files-follow-file-role",
      history: { constructed: "changed test listed without a head listing" },
      driver: (_plan, observe) => {
        observe("verificationFiles", []);
      },
    },
  ],
});
