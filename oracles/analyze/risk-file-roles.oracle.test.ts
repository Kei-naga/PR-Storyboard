/**
 * This oracle owns the promise that deterministic facts follow a file's role: test files and docs
 * do not raise path-based risks, comment-only edits do not raise the auth keyword risk, and the
 * verification files are exactly the test files at head. It checks `Facts.risks` and
 * `Facts.verificationFiles` from `analyzePr` and the arrays from `detectPublicApiChanges` and
 * `detectOverEngineeringSignals`, and owns `file-roles.ts` together with `analyze-pr.ts`,
 * `public-api.ts`, and `over-engineering.ts`, which consult it.
 *
 * ```ts
 * analyzePr(prTouching("pkg/cmd/auth/auth_config_test.go")) // → no auth-permission signal
 * analyzePr(prEditingOnlyComments("pkg/auth/credential.go")) // → no auth-permission signal
 * analyzePr(prCommentingOutCode("src/auth/verify.ts")) // → auth-permission: not comment-only
 * analyzePr(prDeleting("src/foo.ts", "src/foo.test.ts")) // → test-deletion "low", detail names src/foo.ts
 * detectPublicApiChanges([changedFile("tests/test_testing.py")], parser) // → []
 * detectPublicApiChanges([changedFile("docs/examples/client.ts")], parser) // → []
 * analyzePr({ ...pr, headFiles: ["tests/a.test.ts", "tests/README.md", "src/a.ts"] }).verificationFiles
 * // → ["tests/a.test.ts", ...the PR's surviving test files]
 * ```
 *
 * Why does `api/spec/openapi.yaml` keep its signals while `spec/models/user_spec.rb` loses them,
 * and why does `+++ retries;` inside a hunk count as code? A file is a test by its language's
 * convention, not by a substring: `spec/` is a test directory for Ruby only, `testing/` and
 * `src/abTest/` never are, `engineTest.ts` is not a test while `EngineTest.java` is, and a file
 * named `test` is not the directory `test/`. A comment is a comment in the file's own language:
 * `#isAdmin = true;` is code in TypeScript, `-->` is an operator in Haskell, a C++ `//` comment
 * ending in `\` swallows the next line, `<!-->` closes an HTML comment at once, and `---`/`+++`
 * are file headers only before the first hunk.
 *
 * Three roles decide every rule here. A test file follows the approved per-language conventions
 * (names such as `*.test.*`, `*.spec.*`, `*.cy.*`, `*.test-d.*`, `*_test.*`, `test_*.py`,
 * `conftest.py`, `*_spec.*`, `*_unittest.*`, each JVM/.NET/PHP/Swift/Haskell language's
 * own CamelCase suffixes among `*Test`, `*Tests`, `*IT`, `*Spec`, `*Suite`; directories `tests/`, `test/`, `Tests/`, `__tests__/`, `e2e/`, `testdata/`,
 * `integration_test/`, `test_driver/`, all eleven Gradle and Kotlin Multiplatform test source
 * sets such as `src/androidTest/` and `src/jvmTest/`, `*.Tests/`, `*.UnitTests/`, `*.IntegrationTests/`, and
 * Ruby's `spec/`). A doc file is `*.md`, `*.mdx`, `*.rst`, `*.adoc`, or under `docs/`, and a data
 * file is yml/yaml/json/toml/ini/cfg or a `.env` file; both compare without regard to case. Paths
 * read `\` as `/`. A test that is also a doc or data file (`tests/README.md`, `testdata/*.json`,
 * `.env.test.local`) holds no test code, and neither does anything under `testdata/`. A comment-only diff has a changed line inside a hunk, and
 * every changed line is blank or a whole comment in the file's language: `//` lines and
 * slash-star blocks for C-family files (a C or C++ `//` line must not end in `\`), `#` for hash
 * languages and extensionless names, `--` for SQL, `--` followed by a non-symbol for Haskell, and
 * `<!--` blocks for markup. A block comment must open and close within consecutive added (or
 * removed) lines with nothing after its close, so commenting out unchanged code is not
 * comment-only, and an unknown extension never is.
 *
 * For every PR, the built-in auth keyword rule raises `auth-permission` only for a file that is
 * neither a test nor a doc and whose diff is not comment-only, while a `risk.authPaths` match
 * raises it for any file. For every PR, `config-env` from a `config/` directory or an added
 * environment reference, and `db-migration`, are raised only for files that are neither tests nor
 * docs, a comment-only diff still raises both, and a `.env` file raises `config-env` whatever its
 * role. For every PR, `test-insufficient` counts only included code files (not tests, docs, data,
 * `.github/**`, or noise), fires at 50 such lines when no included test-code file changed, and
 * cites only code files. For every deleted test-code file, `test-deletion` is `low` and names the
 * implementations when an included code file with the same subject is deleted in the same PR, and
 * `high` otherwise; a noise file (a snapshot, mock, or fixture) raises none. The subject is the name without its extension, a TypeScript `.d`, and the test
 * marker its language uses: a CamelCase suffix only where that language's convention lists it,
 * and `test_` only for Python. For every changed file, `detectPublicApiChanges` and
 * `detectOverEngineeringSignals` emit nothing for a test or doc file. For every PR and head
 * listing, `verificationFiles` lists once each, in UTF-16 order, the test-code paths that the
 * listing names or that the PR keeps (not deletes): a PR's own test counts even when the listing
 * is missing or truncated (docs/adr/0016-mapping-behavior-to-verification.md). All of these rest on
 * docs/adr/0005-deterministic-shallow-analysis.md and the decision recorded in each law's authority. A break shows up as
 * a high-severity signal on a test or doc, or as a missing signal on production code.
 *
 * The model reads each history's construction: the directory, the naming convention, the
 * extension, the stem, the separator, and the content kind. It never matches the rendered path,
 * so it shares no glob with production. Constructed histories enter each test directory and naming
 * convention, each look-alike, each doc and data extension, each comment syntax with and without
 * file headers, every disguised line alone among comments, commenting out and back in, each way
 * of breaking a block comment, a hunk with
 * no changed line, noise areas, and the deletion pairings; each is merged with the generated
 * history when the merge keeps it in its state. The driver records every signal of the law's kind
 * with its severity, title, detail, and evidence, and the check compares them exactly.
 *
 * Limits: roles come from paths and diff lines only, so Rust inline `#[cfg(test)]` modules are not
 * tests here; `test-deletion` pairs by file name, so a test named after a different subject stays
 * `high`. Rendered paths use five stems and up to five files per PR.
 */

import { differs, type Observation, oracleProperty, pass, violation } from "@tanstack/oracles";
import {
  analyzePr,
  createTreeSitterCodeParser,
  detectOverEngineeringSignals,
  detectPublicApiChanges,
} from "../../src/core/analyze/index.js";
import type { FactRiskSignal, PrData } from "../../src/core/schemas/index.js";
import {
  ALL_FLAVORS,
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
  isCommentOnly,
  isDataFile,
  isDocFile,
  isDotenvFile,
  isNoiseFile,
  isTestCodeFile,
  isTestFile,
  isTestNaming,
  MAX_FILES,
  MAX_HEAD_ONLY_FILES,
  type Prefix,
  pathKey,
  type RoleFile,
  type RolePlan,
  renderExportSource,
  renderPatch,
  renderPath,
  roleFile,
  rolePlanArbitrary,
  type Stem,
  splitFlavor,
  subjectOf,
  type VerificationPlan,
  verificationPlanArbitrary,
} from "./file-roles-model.js";

const parser = await createTreeSitterCodeParser();

const DECISION =
  "docs/adr/0005-deterministic-shallow-analysis.md; issue #32; Decision by Kei-naga (GitHub Kei-naga), 2026-12-13";
const AUTHORITY_AUTH = `${DECISION}: the built-in auth keyword rule skips test files, doc files, and comment-only diffs (whole comments in the file's own language, blocks balanced within changed lines, headers only before the first hunk); an explicit risk.authPaths match always fires`;
const AUTHORITY_CONFIG = `${DECISION}: config-env from config/ paths and added environment references skips test and doc files; .env files always raise config-env`;
const AUTHORITY_DB = `${DECISION}: db-migration skips test and doc files and still fires on comment-only edits`;
const AUTHORITY_INSUFFICIENT = `${DECISION}: test-insufficient counts and cites only included code files (not tests, docs, data files including .env, .github/**, or noise), and only included test files holding test code (not docs, data, or testdata/) silence it`;
const AUTHORITY_DELETION = `${DECISION}: a deleted test-code file whose implementation (an included code file with the same subject) is deleted in the same PR is downgraded to low and names it; docs, data files, testdata/, and noise files raise no test-deletion`;
const AUTHORITY_API = `${DECISION}: public-api skips test and doc files for every kind of change`;
const AUTHORITY_OVER = `${DECISION}: detectOverEngineeringSignals skips test and doc files, under the same role conventions as analyzePr`;
const ROLE_LIMITS =
  "Paths come from 29 root directories, 10 areas, 5 stems, both separators, and the approved naming conventions (with look-alikes) of 37 extensions; up to 5 files per PR.";

const TEST_PREFIXES: ReadonlyArray<Prefix> = [
  "tests",
  "test",
  "__tests__",
  "e2e",
  "testdata",
  "integration_test",
  "test_driver",
  "Tests",
  "src/test",
  "src/androidTest",
  "src/commonTest",
  "src/jvmTest",
  "src/androidUnitTest",
  "src/androidInstrumentedTest",
  "src/jsTest",
  "src/iosTest",
  "src/nativeTest",
  "src/unitTest",
  "src/integrationTest",
  "src/functionalTest",
  "Foo.Tests",
  "Foo.UnitTests",
  "Foo.IntegrationTests",
];
const isTestFlavor = (flavor: string): boolean => {
  const { ext, naming } = splitFlavor(flavor);
  return isTestNaming(ext, naming);
};
const TEST_FLAVORS = ALL_FLAVORS.filter(isTestFlavor);
const LOOK_ALIKE_FLAVORS = [
  "ts:camel-test",
  "ts:camel-tests",
  "ts:camel-spec",
  "ts:test-prefix",
  "py:camel-test",
  "java:camel-spec",
  "scala:camel-test",
] as const;
// Look-alikes in a test directory, each with the plain name a stripped marker would wrongly match.
const PAIRING_LOOK_ALIKES = [
  ["ts:camel-test", "ts:plain"],
  ["ts:test-prefix", "ts:plain"],
  ["java:camel-spec", "java:plain"],
  ["scala:camel-test", "scala:plain"],
] as const;
const DOC_EXTS = ["md", "MD", "mdx", "rst", "adoc"] as const;
const DATA_EXTS = ["yml", "yaml", "YAML", "json", "toml", "ini", "cfg", "dotenv"] as const;
const STEMS: ReadonlyArray<Stem> = ["engine", "security", "session", "latest", "widget"];

interface ObservedRisk {
  kind: string;
  severity: string;
  title: string;
  detail: string | null;
  evidence: Array<string>;
}

function toObserved(risks: ReadonlyArray<FactRiskSignal>): Array<ObservedRisk> {
  return risks.map((risk) => ({
    kind: String(risk.kind),
    severity: String(risk.severity),
    title: String(risk.title),
    detail: risk.detail === undefined ? null : String(risk.detail),
    evidence: risk.evidence.map((ref) => String(ref.path)),
  }));
}

function getRisks(
  observations: ReadonlyArray<Observation>,
  law: string,
): { ok: true; value: Array<ObservedRisk> } | { ok: false; result: ReturnType<typeof violation> } {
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
  return { ok: true, value: found.value as Array<ObservedRisk> };
}

function toPr(plan: RolePlan): PrData {
  return {
    schemaVersion: 2,
    repo: "example/pr-storyboard",
    number: 32,
    title: "Touch files with different roles",
    body: "",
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
        noise: { extra: [] },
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

// One disguised line per stem (see `disguisedLine` in the model): each family's lines in order.
const DISGUISED_COUNTS = [
  ["ts", 5],
  ["cc", 5],
  ["py", 4],
  ["sql", 3],
  ["hs", 5],
  ["html", 4],
] as const;
const DISGUISED_CASES = DISGUISED_COUNTS.flatMap(([ext, count]) =>
  STEMS.slice(0, count).map((stem) => ({ ext, stem })),
);
const COMMENTED_OUT_CASES = [
  { ext: "ts", status: "added" },
  { ext: "ts", status: "deleted" },
  { ext: "html", status: "added" },
  { ext: "html", status: "deleted" },
  { ext: "py", status: "modified" },
] as const;
const BROKEN_BLOCK_CASES = (["ts", "html"] as const).flatMap((ext) =>
  STEMS.slice(0, 3).map((stem) => ({ ext, stem })),
);
const COMMENT_EXTS = [
  "cc",
  "py",
  "sql",
  "hs",
  "html",
  "none",
  "dotfile",
  "dotenv",
  "DOTENV",
] as const;

const AUTH_CASES: ReadonlyArray<Construction> = [
  ...TEST_PREFIXES.map((prefix) => ({
    state: `auth skipped in test dir ${prefix}`,
    plan: one({ prefix, area: "auth" }),
  })),
  {
    state: "auth skipped in ruby spec dir",
    plan: one({ prefix: "spec", area: "auth", flavor: "rb:plain" }),
  },
  ...TEST_FLAVORS.map((flavor) => ({
    state: `auth skipped for test naming ${flavor}`,
    plan: one({ area: "auth", flavor }),
  })),
  ...DOC_EXTS.map((ext) => ({
    state: `auth skipped for doc ext ${ext}`,
    plan: one({ area: "auth", flavor: `${ext}:plain` }),
  })),
  ...(["docs", "Docs"] as const).map((prefix) => ({
    state: `auth skipped in docs dir ${prefix}`,
    plan: one({ prefix, area: "auth" }),
  })),
  { state: "auth fires in non-ruby spec dir", plan: one({ prefix: "spec", area: "auth" }) },
  { state: "auth fires in testing dir", plan: one({ prefix: "testing", area: "auth" }) },
  { state: "auth fires in src/abTest dir", plan: one({ prefix: "src/abTest", area: "auth" }) },
  ...LOOK_ALIKE_FLAVORS.map((flavor) => ({
    state: `auth fires for look-alike ${flavor}`,
    plan: one({ area: "auth", flavor }),
  })),
  {
    state: "auth fires for declaration file",
    plan: one({ area: "auth", flavor: "ts:declaration" }),
  },
  {
    state: "auth fires for Latest.java",
    plan: one({ area: "auth", stem: "latest", flavor: "java:plain" }),
  },
  ...(["bare-test", "bare-docs"] as const).map((naming) => ({
    state: `auth fires for extensionless file ${naming}`,
    plan: one({ area: "auth", flavor: `none:${naming}` }),
  })),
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
    state: "auth fires for comments in unknown syntax",
    plan: one({ area: "auth", content: "comment", flavor: "txt:plain" }),
  },
  {
    state: "auth skipped for removed dash comments",
    plan: one({ area: "auth", content: "comment", flavor: "sql:plain", status: "deleted" }),
  },
  {
    state: "auth skipped for comment-only with diff headers",
    plan: one({ area: "auth", content: "headed-comment" }),
  },
  {
    state: "auth skipped for removed dash comments with diff headers",
    plan: one({ area: "auth", content: "headed-comment", flavor: "sql:plain", status: "deleted" }),
  },
  ...DISGUISED_CASES.map(({ ext, stem }) => ({
    state: `auth fires for disguised ${ext} line ${stem}`,
    plan: one({ area: "auth", content: "disguised", flavor: `${ext}:plain`, stem }),
  })),
  ...COMMENTED_OUT_CASES.map(({ ext, status }) => ({
    state: `auth fires for commented-out ${ext} ${status}`,
    plan: one({ area: "auth", content: "commented-out", flavor: `${ext}:plain`, status }),
  })),
  ...BROKEN_BLOCK_CASES.map(({ ext, stem }) => ({
    state: `auth fires for broken ${ext} block ${stem}`,
    plan: one({ area: "auth", content: "broken-block", flavor: `${ext}:plain`, stem }),
  })),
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
  "auth skipped in ruby spec dir": (plan) =>
    anyFile(plan, (f) => keywordFile(f) && f.prefix === "spec" && flavorOf(f).ext === "rb"),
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
  ...Object.fromEntries(
    (["docs", "Docs"] as const).map((prefix) => [
      `auth skipped in docs dir ${prefix}`,
      (plan: RolePlan) => anyFile(plan, (f) => keywordFile(f) && f.prefix === prefix),
    ]),
  ),
  "auth fires in non-ruby spec dir": (plan) =>
    anyFile(plan, (f) => firingKeyword(f) && f.prefix === "spec"),
  "auth fires in testing dir": (plan) =>
    anyFile(plan, (f) => firingKeyword(f) && f.prefix === "testing"),
  "auth fires in src/abTest dir": (plan) =>
    anyFile(plan, (f) => firingKeyword(f) && f.prefix === "src/abTest"),
  ...Object.fromEntries(
    LOOK_ALIKE_FLAVORS.map((flavor) => [
      `auth fires for look-alike ${flavor}`,
      (plan: RolePlan) => anyFile(plan, (f) => firingKeyword(f) && f.flavor === flavor),
    ]),
  ),
  "auth fires for declaration file": (plan) =>
    anyFile(plan, (f) => firingKeyword(f) && f.flavor === "ts:declaration"),
  "auth fires for Latest.java": (plan) =>
    anyFile(plan, (f) => firingKeyword(f) && f.stem === "latest" && f.flavor === "java:plain"),
  ...Object.fromEntries(
    (["bare-test", "bare-docs"] as const).map((naming) => [
      `auth fires for extensionless file ${naming}`,
      (plan: RolePlan) => anyFile(plan, (f) => firingKeyword(f) && f.flavor === `none:${naming}`),
    ]),
  ),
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
  "auth fires for comments in unknown syntax": (plan) =>
    anyFile(plan, (f) => firingKeyword(f) && f.content === "comment" && flavorOf(f).ext === "txt"),
  "auth skipped for removed dash comments": (plan) =>
    anyFile(
      plan,
      (f) => skippedComment(f) && ["sql", "hs"].includes(flavorOf(f).ext) && f.status === "deleted",
    ),
  "auth skipped for comment-only with diff headers": (plan) =>
    anyFile(plan, (f) => skippedComment(f) && f.content === "headed-comment"),
  "auth skipped for removed dash comments with diff headers": (plan) =>
    anyFile(
      plan,
      (f) =>
        skippedComment(f) &&
        f.content === "headed-comment" &&
        ["sql", "hs"].includes(flavorOf(f).ext) &&
        f.status === "deleted",
    ),
  ...Object.fromEntries(
    DISGUISED_CASES.map(({ ext, stem }) => [
      `auth fires for disguised ${ext} line ${stem}`,
      (plan: RolePlan) =>
        anyFile(
          plan,
          (f) =>
            firingKeyword(f) &&
            f.content === "disguised" &&
            flavorOf(f).ext === ext &&
            f.stem === stem,
        ),
    ]),
  ),
  ...Object.fromEntries(
    COMMENTED_OUT_CASES.map(({ ext, status }) => [
      `auth fires for commented-out ${ext} ${status}`,
      (plan: RolePlan) =>
        anyFile(
          plan,
          (f) =>
            firingKeyword(f) &&
            f.content === "commented-out" &&
            flavorOf(f).ext === ext &&
            f.status === status,
        ),
    ]),
  ),
  ...Object.fromEntries(
    BROKEN_BLOCK_CASES.map(({ ext, stem }) => [
      `auth fires for broken ${ext} block ${stem}`,
      (plan: RolePlan) =>
        anyFile(
          plan,
          (f) =>
            firingKeyword(f) &&
            f.content === "broken-block" &&
            flavorOf(f).ext === ext &&
            f.stem === stem,
        ),
    ]),
  ),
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
  owns: ["src/core/analyze/analyze-pr.ts", "src/core/analyze/file-roles.ts"],
  law: {
    statement:
      "For every PR, the built-in auth keyword rule raises auth-permission only for a file that is neither a test nor a doc and whose diff is not comment-only in the file's own comment syntax, while a risk.authPaths match raises it for any file.",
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
      name: "rejects auth-permission on a Go test file",
      law: "auth-permission-follows-file-role",
      history: { constructed: "auth skipped for test naming go:underscore-test" },
      driver: (plan, observe) => {
        const path = renderPath(plan.files[0] as RoleFile);
        observe("risks", [
          {
            kind: "auth-permission",
            severity: "high",
            title: `Authentication or permission path changed: ${path}`,
            detail: null,
            evidence: [path],
          },
        ]);
      },
    },
    {
      name: "rejects a missing auth-permission when code is commented out",
      law: "auth-permission-follows-file-role",
      history: { constructed: "auth fires for commented-out ts added" },
      driver: (_plan, observe) => {
        observe("risks", []);
      },
    },
  ],
});

// ---------------------------------------------------------------------------------------------
// Law: config-env from config/ paths and environment references follows the file's role.
// ---------------------------------------------------------------------------------------------

const CONFIG_CASES: ReadonlyArray<Construction> = [
  { state: "config dir fires", plan: one({ area: "config" }) },
  { state: "config dir fires for comment-only", plan: one({ area: "config", content: "comment" }) },
  { state: "config dir skipped for test", plan: one({ prefix: "tests", area: "config" }) },
  { state: "config dir skipped for doc", plan: one({ area: "config", flavor: "md:plain" }) },
  ...(["ts", "tsx", "go", "py", "rb"] as const).map((ext) => ({
    state: `env reference fires in ${ext}`,
    plan: one({ content: "env", flavor: `${ext}:plain` }),
  })),
  {
    state: "env reference skipped for test",
    plan: one({ content: "env", flavor: "go:underscore-test" }),
  },
  { state: "env reference skipped for doc", plan: one({ prefix: "docs", content: "env" }) },
  { state: "env reference removed only", plan: one({ content: "env", status: "deleted" }) },
  { state: "dotenv fires for code role", plan: one({ flavor: "dotenv:plain" }) },
  { state: "dotenv fires in test dir", plan: one({ prefix: "tests", flavor: "dotenv:plain" }) },
  { state: "dotenv fires with test name", plan: one({ flavor: "dotenv:dot-test" }) },
  { state: "dotenv fires in upper case", plan: one({ flavor: "DOTENV:plain" }) },
  { state: "dotenv fires in docs dir", plan: one({ prefix: "docs", flavor: "dotenv:plain" }) },
];

const isDotenv = isDotenvFile;

const CONFIG_PREDICATES: Predicates = {
  "config dir fires": (plan) => anyFile(plan, (f) => f.area === "config" && plainRole(f)),
  "config dir fires for comment-only": (plan) =>
    anyFile(plan, (f) => f.area === "config" && plainRole(f) && isCommentOnly(f)),
  "config dir skipped for test": (plan) =>
    anyFile(plan, (f) => f.area === "config" && isTestFile(f) && !isDotenv(f)),
  "config dir skipped for doc": (plan) =>
    anyFile(plan, (f) => f.area === "config" && !isTestFile(f) && isDocFile(f) && !isDotenv(f)),
  ...Object.fromEntries(
    (["ts", "tsx", "go", "py", "rb"] as const).map((ext) => [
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
  "env reference removed only": (plan) =>
    anyFile(
      plan,
      (f) =>
        f.content === "env" &&
        f.status === "deleted" &&
        plainRole(f) &&
        f.area !== "config" &&
        !isDotenv(f),
    ),
  "dotenv fires for code role": (plan) => anyFile(plan, (f) => isDotenv(f) && plainRole(f)),
  "dotenv fires in upper case": (plan) =>
    anyFile(plan, (f) => flavorOf(f).ext === "DOTENV" && plainRole(f)),
  "dotenv fires in test dir": (plan) =>
    anyFile(plan, (f) => isDotenv(f) && TEST_PREFIXES.includes(f.prefix)),
  "dotenv fires with test name": (plan) =>
    anyFile(plan, (f) => isDotenv(f) && flavorOf(f).naming === "dot-test"),
  "dotenv fires in docs dir": (plan) => anyFile(plan, (f) => isDotenv(f) && isDocFile(f)),
};

oracleProperty({
  id: "config-env-follows-file-role",
  owns: ["src/core/analyze/analyze-pr.ts", "src/core/analyze/file-roles.ts"],
  law: {
    statement:
      "For every PR, config-env from a config/ directory or an added environment reference is raised only for files that are neither tests nor docs, a comment-only diff in config/ still raises it, and a .env file raises it whatever its role.",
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
      name: "rejects config-env on a test under config/",
      law: "config-env-follows-file-role",
      history: { constructed: "config dir skipped for test" },
      driver: (plan, observe) => {
        const path = renderPath(plan.files[0] as RoleFile);
        observe("risks", [
          {
            kind: "config-env",
            severity: "medium",
            title: `Environment or configuration changed: ${path}`,
            detail: null,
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
};

oracleProperty({
  id: "db-migration-follows-file-role",
  owns: ["src/core/analyze/analyze-pr.ts", "src/core/analyze/file-roles.ts"],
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
            title: `Database migration or schema changed: ${path}`,
            detail: null,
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
  ...(["docs", "Docs"] as const).map((prefix) => ({
    state: `docs dir ${prefix} not counted`,
    plan: many({ ...code40 }, { ...code40, prefix }),
  })),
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
      ["code in testdata dir", { prefix: "testdata", flavor: "go:plain" }],
      ["dotenv test name", { flavor: "dotenv:dot-test" }],
      ["noise test name", { area: "fixtures", flavor: "ts:dot-test" }],
    ] as const
  ).map(([label, file]) => ({
    state: `${label} does not silence`,
    plan: many({ ...code25 }, { ...code25, stem: "latest" }, file),
  })),
  ...(
    [
      ["extensionless file named test", { flavor: "none:bare-test" }],
      ["extensionless file named docs", { flavor: "none:bare-docs" }],
      ["src/abTest dir", { prefix: "src/abTest" }],
      ["look-alike ts:camel-test", { flavor: "ts:camel-test" }],
    ] as const
  ).map(([label, file]) => ({
    state: `${label} counted as code`,
    plan: many({ ...code25 }, { ...code25, stem: "latest", ...file }),
  })),
  {
    state: "evidence cites code only",
    plan: many({ ...code25 }, { ...code25, stem: "latest" }, { flavor: "md:plain" }),
  },
];

const codeLines = (plan: RolePlan): number =>
  plan.files.filter(isCodeFile).reduce((sum, f) => sum + f.additions + f.deletions, 0);
const noTests = (plan: RolePlan): boolean =>
  !plan.files.some((f) => isTestCodeFile(f) && !isNoiseFile(f));
const nonCodeTipsOver = (plan: RolePlan, test: (f: RoleFile) => boolean): boolean =>
  noTests(plan) &&
  codeLines(plan) < 50 &&
  codeLines(plan) +
    plan.files
      .filter((f) => !isCodeFile(f) && test(f))
      .reduce((s, f) => s + f.additions + f.deletions, 0) >=
    50;
const firesWith = (plan: RolePlan, test: (f: RoleFile) => boolean): boolean =>
  noTests(plan) && codeLines(plan) >= 50 && plan.files.some(test);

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
  ...Object.fromEntries(
    (["docs", "Docs"] as const).map((prefix) => [
      `docs dir ${prefix} not counted`,
      (plan: RolePlan) => nonCodeTipsOver(plan, (f) => f.prefix === prefix),
    ]),
  ),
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
  "extensionless file named test counted as code": (plan) =>
    firesWith(plan, (f) => isCodeFile(f) && f.flavor === "none:bare-test"),
  "extensionless file named docs counted as code": (plan) =>
    firesWith(plan, (f) => isCodeFile(f) && f.flavor === "none:bare-docs"),
  "src/abTest dir counted as code": (plan) =>
    firesWith(plan, (f) => isCodeFile(f) && f.prefix === "src/abTest"),
  "look-alike ts:camel-test counted as code": (plan) =>
    firesWith(plan, (f) => isCodeFile(f) && f.flavor === "ts:camel-test"),
  "evidence cites code only": (plan) => firesWith(plan, (f) => !isCodeFile(f)),
};

oracleProperty({
  id: "test-insufficient-counts-code-files",
  owns: ["src/core/analyze/analyze-pr.ts", "src/core/analyze/file-roles.ts"],
  law: {
    statement:
      "For every PR, test-insufficient fires iff the included code files (not tests, docs, data files including .env, .github/**, or noise) change at least 50 lines and no included test file holding test code (not a doc, a data file, or under testdata/) changed, and it cites only those code files.",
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
      name: "rejects counting README lines as code",
      law: "test-insufficient-counts-code-files",
      history: { constructed: "non-code ext md not counted" },
      driver: (plan, observe) => {
        observe("risks", [
          {
            kind: "test-insufficient",
            severity: "medium",
            title: "Large code change (80 lines) without test updates",
            detail: null,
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
      ["go:underscore-test", "go:plain"],
      ["py:test-prefix", "py:plain"],
      ["java:camel-test", "java:plain"],
      ["rb:underscore-spec", "rb:plain"],
      ["ts:dot-test-d", "ts:declaration"],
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
  ...PAIRING_LOOK_ALIKES.map(([flavor]) => ({
    state: `look-alike ${flavor} in test dir pairs by whole name`,
    plan: many({ prefix: "tests", flavor, ...gone }, { flavor, ...gone }),
  })),
  ...PAIRING_LOOK_ALIKES.map(([flavor, plainFlavor]) => ({
    state: `look-alike ${flavor} in test dir keeps high`,
    plan: many({ prefix: "tests", flavor, ...gone }, { flavor: plainFlavor, ...gone }),
  })),
  {
    state: "two implementations listed",
    plan: many(
      { flavor: "ts:dot-test", ...gone },
      { flavor: "ts:plain", ...gone },
      { flavor: "go:plain", ...gone },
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
    state: "paired dotfile deletion low",
    plan: many(
      { prefix: "tests", flavor: "dotfile:plain", ...gone },
      { flavor: "dotfile:plain", ...gone },
    ),
  },
  {
    state: "other dotfile keeps high",
    plan: many(
      { prefix: "tests", flavor: "dotfile:plain", ...gone },
      { stem: "latest", flavor: "dotfile:plain", ...gone },
    ),
  },
  {
    state: "deleted test namesake keeps high",
    plan: many({ flavor: "ts:dot-test", ...gone }, { flavor: "ts:dot-spec", ...gone }),
  },
  ...(
    [
      ["doc in test dir", { prefix: "tests", flavor: "md:plain" }],
      ["data in testdata dir", { prefix: "testdata", flavor: "json:plain" }],
      ["code in testdata dir", { prefix: "testdata", flavor: "go:plain" }],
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
        ["go:underscore-test", "go:plain"],
        ["py:test-prefix", "py:plain"],
        ["java:camel-test", "java:plain"],
        ["rb:underscore-spec", "rb:plain"],
        ["ts:dot-test-d", "ts:declaration"],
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
  ...Object.fromEntries(
    PAIRING_LOOK_ALIKES.map(([flavor]) => [
      `look-alike ${flavor} in test dir pairs by whole name`,
      (plan: RolePlan) =>
        deletedTests(plan).some((t) => t.flavor === flavor && pairedImpls(plan, t).length > 0),
    ]),
  ),
  ...Object.fromEntries(
    PAIRING_LOOK_ALIKES.map(([flavor, plainFlavor]) => [
      `look-alike ${flavor} in test dir keeps high`,
      (plan: RolePlan) =>
        deletedTests(plan).some(
          (t) =>
            t.flavor === flavor &&
            pairedImpls(plan, t).length === 0 &&
            plan.files.some(
              (f) =>
                f.status === "deleted" &&
                isCodeFile(f) &&
                f.flavor === plainFlavor &&
                f.stem === t.stem,
            ),
        ),
    ]),
  ),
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
  "paired dotfile deletion low": (plan) =>
    deletedTests(plan).some(
      (t) => flavorOf(t).ext === "dotfile" && pairedImpls(plan, t).length > 0,
    ),
  "other dotfile keeps high": (plan) =>
    unpaired(
      plan,
      (t) =>
        flavorOf(t).ext === "dotfile" &&
        plan.files.some(
          (f) =>
            f.status === "deleted" &&
            isCodeFile(f) &&
            flavorOf(f).ext === "dotfile" &&
            subjectOf(f) !== subjectOf(t),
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
  owns: ["src/core/analyze/analyze-pr.ts", "src/core/analyze/file-roles.ts"],
  law: {
    statement:
      "For every deleted, included test file holding test code (not a doc, a data file, or under testdata/), test-deletion is low and names the deleted implementations when an included code file with the same subject is deleted in the same PR, and high without detail otherwise.",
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
            title: `Test file deleted: ${path}`,
            detail: null,
            evidence: [path],
          },
        ]);
      },
    },
  ],
});

// ---------------------------------------------------------------------------------------------
// Laws: public-api and over-engineering skip test files.
// ---------------------------------------------------------------------------------------------

interface ExportCase {
  state: string;
  set: { prefix: Prefix; flavor: string; change?: ExportChange; shape?: ExportPlan["shape"] };
}

const CHANGES: ReadonlyArray<ExportChange> = ["added", "modified", "deleted", "patch-only"];
const EXPORT_TEST_FLAVORS = EXPORT_FLAVORS.filter(isTestFlavor);
const EXPORT_LOOK_ALIKES = LOOK_ALIKE_FLAVORS.filter((flavor) => EXPORT_FLAVORS.includes(flavor));
// A change both detectors judge by role: an added plain export.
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
  { state: "export flagged in plain file", set: { prefix: "", flavor: "go:plain", ...JUDGED } },
  {
    state: "export flagged in non-ruby spec dir",
    set: { prefix: "spec", flavor: "ts:plain", ...JUDGED },
  },
  ...(["docs", "Docs"] as const).map((prefix) => ({
    state: `export skipped in docs dir ${prefix}`,
    set: { prefix, flavor: "ts:plain", ...JUDGED },
  })),
  {
    state: "export flagged in src/abTest dir",
    set: { prefix: "src/abTest", flavor: "js:plain", ...JUDGED },
  },
  ...EXPORT_LOOK_ALIKES.map((flavor) => ({
    state: `export flagged for look-alike ${flavor}`,
    set: { prefix: "" as const, flavor, ...JUDGED },
  })),
];

function exportReached(plan: ExportPlan): Array<string> {
  const { file, change } = plan;
  const test = isTestFile(file) || isDocFile(file);
  const states: Array<string> = [];
  // Role states count only where both detectors reach the role check: over-engineering judges
  // added or modified files, and public-api judges plain exports.
  const judged = !declaresAbstraction(plan) && (change === "added" || change === "modified");
  if (judged && isTestFlavor(file.flavor)) {
    states.push(`export skipped for test naming ${file.flavor}`);
  }
  if (judged && TEST_PREFIXES.includes(file.prefix)) {
    states.push(`export skipped in test dir ${file.prefix}`);
  }
  if (judged && (file.prefix === "docs" || file.prefix === "Docs")) {
    states.push(`export skipped in docs dir ${file.prefix}`);
  }
  states.push(test ? `test file skipped when ${change}` : `plain file judged when ${change}`);
  if (declaresAbstraction(plan) && (change === "added" || change === "modified")) {
    states.push(test ? "abstraction skipped in test file" : "abstraction judged in plain file");
  }
  if (judged && !test) {
    if (file.prefix === "") states.push("export flagged in plain file");
    if (file.prefix === "spec") states.push("export flagged in non-ruby spec dir");
    if (file.prefix === "src/abTest") states.push("export flagged in src/abTest dir");
    if (EXPORT_LOOK_ALIKES.some((flavor) => flavor === file.flavor)) {
      states.push(`export flagged for look-alike ${file.flavor}`);
    }
  }
  return states;
}

const capitalized = (stem: string): string => `${stem.charAt(0).toUpperCase()}${stem.slice(1)}`;

// What each detector emits for a file that is not a test. A deleted export is a breaking change;
// any other change adds it. Only a file with its head content is judged for over-engineering.
function exportSignals(plan: ExportPlan, kind: "public-api" | "over-engineering"): ExpectedRisk[] {
  const path = renderPath(plan.file);
  const { name } = renderExportSource(plan);
  const abstraction = declaresAbstraction(plan);
  if (kind === "public-api") {
    if (abstraction) return [];
    return plan.change === "deleted"
      ? [
          {
            kind,
            severity: "high",
            title: `Public API breaking change in ${path}`,
            detail: `Removed: ${name}`,
            evidence: [path],
          },
        ]
      : [
          {
            kind,
            severity: "medium",
            title: `Public API export added in ${path}`,
            detail: `Added: ${name}`,
            evidence: [path],
          },
        ];
  }
  if (plan.change === "deleted" || plan.change === "patch-only") return [];
  return abstraction
    ? [
        {
          kind,
          severity: "low",
          title: `Single-implementation abstraction "${name}" in ${path}`,
          detail: `New interface "${name}" has only 1 implementation (${path}:${capitalized(plan.file.stem)}Impl).`,
          evidence: [path],
        },
      ]
    : [
        {
          kind,
          severity: "low",
          title: `Unused new export in ${path}`,
          detail: `Unused exports: ${name}`,
          evidence: [path],
        },
      ];
}

function exportExpected(
  plan: ExportPlan,
  kind: "public-api" | "over-engineering",
): Array<ExpectedRisk> {
  return isTestFile(plan.file) || isDocFile(plan.file) ? [] : exportSignals(plan, kind);
}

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

function driveExport(
  plan: ExportPlan,
  observe: (checkpoint: string, value: unknown) => void,
  detect: "public-api" | "over-engineering",
): void {
  const path = renderPath(plan.file);
  const { content } = renderExportSource(plan);
  const changed = [changedFile(plan, path, content)];
  const repoFiles = plan.change === "deleted" ? [] : [{ path, content }];
  try {
    const risks =
      detect === "public-api"
        ? detectPublicApiChanges(changed, parser)
        : detectOverEngineeringSignals(repoFiles, changed, parser);
    observe("risks", toObserved(risks));
  } catch (error) {
    observe("threw", error instanceof Error ? `${error.name}: ${error.message}` : String(error));
  }
}

const EXPORT_HISTORIES = {
  arbitrary: exportPlanArbitrary,
  runs: 50,
  fixedSeeds: [42],
  states: EXPORT_CASES.map((c) => c.state),
  // Each case sets the fields its state depends on; the stem and the rest come from the base.
  constructed: EXPORT_CASES.map(({ state, set }) => ({
    name: state,
    enters: [state],
    build: (base: ExportPlan): ExportPlan => ({
      file: { ...base.file, prefix: set.prefix, flavor: set.flavor },
      change: set.change ?? base.change,
      shape: set.shape ?? base.shape,
    }),
  })),
};
const EXPORT_LIMITS =
  "One changed TS/TSX/JS/Python/Go/Rust file per history (added, modified, deleted, or patch-only), named after the approved conventions and their look-alikes; abstractions are TypeScript only.";

function checkExport(
  detect: "public-api" | "over-engineering",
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
      risks.value.filter((risk) => risk.kind === detect),
      expected,
      `${detect} signals differed from the role model`,
    ) ?? pass
  );
}

oracleProperty({
  id: "public-api-skips-test-files",
  owns: ["src/core/analyze/public-api.ts", "src/core/analyze/file-roles.ts"],
  law: {
    statement:
      "For every changed file (added, modified, deleted, or patch-only), detectPublicApiChanges emits the public-api signal for its export change iff the file is neither a test nor a doc file.",
    authority: AUTHORITY_API,
    limits: EXPORT_LIMITS,
  },
  histories: EXPORT_HISTORIES,
  model: (plan) => exportExpected(plan, "public-api"),
  reached: exportReached,
  driver: (plan, observe) => driveExport(plan, observe, "public-api"),
  check: (_plan, observations, expected) =>
    checkExport("public-api", "public-api-skips-test-files", observations, expected),
  calibrations: [
    {
      name: "rejects public-api for a pytest module",
      law: "public-api-skips-test-files",
      history: { constructed: "export skipped for test naming py:test-prefix" },
      driver: (plan, observe) => {
        observe(
          "risks",
          exportSignals({ ...plan, change: "added", shape: "export" }, "public-api"),
        );
      },
    },
  ],
});

oracleProperty({
  id: "over-engineering-skips-test-files",
  owns: ["src/core/analyze/over-engineering.ts", "src/core/analyze/file-roles.ts"],
  law: {
    statement:
      "For every changed file with head content, detectOverEngineeringSignals emits no over-engineering signal for a test or doc file, and for any other file emits the unused-export signal for a new export nothing references or the single-implementation signal for a new abstraction with one implementation.",
    authority: AUTHORITY_OVER,
    limits: EXPORT_LIMITS,
  },
  histories: EXPORT_HISTORIES,
  model: (plan) => exportExpected(plan, "over-engineering"),
  reached: exportReached,
  driver: (plan, observe) => driveExport(plan, observe, "over-engineering"),
  check: (_plan, observations, expected) =>
    checkExport("over-engineering", "over-engineering-skips-test-files", observations, expected),
  calibrations: [
    {
      name: "rejects an unused-export signal for a pytest module",
      law: "over-engineering-skips-test-files",
      history: { constructed: "export skipped for test naming py:test-prefix" },
      driver: (plan, observe) => {
        observe(
          "risks",
          exportSignals({ ...plan, change: "added", shape: "export" }, "over-engineering"),
        );
      },
    },
    {
      name: "rejects a single-implementation signal for an abstraction in a test file",
      law: "over-engineering-skips-test-files",
      history: { constructed: "abstraction skipped in test file" },
      driver: (plan, observe) => {
        observe("risks", exportSignals(plan, "over-engineering"));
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
  { state: "untouched production file not listed", plan: listed([{ stem: "widget" }]) },
  {
    state: "changed test listed without a head listing",
    plan: { ...listed([], { flavor: "go:underscore-test" }), hasListing: false },
  },
  {
    state: "changed test missing from a truncated listing still listed",
    plan: {
      ...listed([{ stem: "latest", flavor: "py:test-prefix" }], { flavor: "ts:dot-spec" }),
      listsChangedFiles: false,
    },
  },
  {
    state: "changed test in the listing listed once",
    plan: listed([], { prefix: "tests", flavor: "ts:plain" }),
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
    plan: listed([{ prefix: "testdata", flavor: "go:plain" }]),
  },
  { state: "look-alike not listed", plan: listed([{ flavor: "ts:camel-test" }]) },
  {
    state: "test-named noise file listed",
    plan: listed([{ area: "fixtures", flavor: "ts:dot-test" }]),
  },
  {
    state: "backslash test path listed",
    plan: listed([{ prefix: "tests", flavor: "ts:plain", sep: "\\" }]),
  },
  {
    state: "listing sorted in utf-16 order",
    plan: listed([
      { prefix: "tests", stem: "widget", flavor: "ts:dot-test" },
      { prefix: "Tests", stem: "session", flavor: "cs:camel-test" },
      { prefix: "tests", stem: "engine", flavor: "ts:dot-test" },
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

const VERIFICATION_PREDICATES: Record<string, (plan: VerificationPlan) => boolean> = {
  "untouched test at head listed": (plan) => headOnlyListed(plan, isTestCodeFile),
  "untouched production file not listed": (plan) => headOnlyListed(plan, isCodeFile),
  "changed test listed without a head listing": (plan) =>
    !plan.hasListing && survivingChanged(plan, isTestCodeFile),
  "changed test missing from a truncated listing still listed": (plan) =>
    plan.hasListing && !plan.listsChangedFiles && survivingChanged(plan, isTestCodeFile),
  "changed test in the listing listed once": (plan) =>
    plan.hasListing && plan.listsChangedFiles && survivingChanged(plan, isTestCodeFile),
  "deleted test not listed": (plan) =>
    plan.files.some((f) => f.status === "deleted" && isTestCodeFile(f) && notAtHead(plan, f)),
  "doc in test dir not listed": (plan) => atHead(plan).some((f) => isTestFile(f) && isDocFile(f)),
  "data in test dir not listed": (plan) =>
    atHead(plan).some((f) => isTestFile(f) && isDataFile(f) && !isDocFile(f)),
  "code in testdata dir not listed": (plan) =>
    atHead(plan).some((f) => f.prefix === "testdata" && !isDataFile(f) && !isDocFile(f)),
  "look-alike not listed": (plan) =>
    atHead(plan).some(
      (f) => LOOK_ALIKE_FLAVORS.some((flavor) => flavor === f.flavor) && !isTestFile(f),
    ),
  "test-named noise file listed": (plan) =>
    atHead(plan).some((f) => isNoiseFile(f) && isTestCodeFile(f)),
  "backslash test path listed": (plan) =>
    atHead(plan).some((f) => f.sep === "\\" && f.prefix !== "" && isTestCodeFile(f)),
  "listing sorted in utf-16 order": (plan) => {
    const paths = expectedVerificationFiles(plan);
    return paths.length >= 3 && paths.some((path) => /^[A-Z]/.test(path));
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
  owns: ["src/core/analyze/analyze-pr.ts", "src/core/analyze/file-roles.ts"],
  law: {
    statement:
      "For every PR and head file listing, facts.verificationFiles lists once each, in UTF-16 order, every path in pr.headFiles or among the PR's files that are not deleted that is a test file holding test code (not a doc, a data file, or under testdata/).",
    authority:
      "docs/adr/0016-mapping-behavior-to-verification.md; Issue #45; Decision by Kei-naga (GitHub Kei-naga), 2026-12-17: facts.verificationFiles holds the test files at head, by the role rule that decides test code for the test signals; a file the PR keeps counts even when the head listing is missing or truncated, and a deleted one does not",
    limits: `${ROLE_LIMITS} Up to ${MAX_HEAD_ONLY_FILES} files at head besides the PR's own.`,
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
      name: "rejects dropping a changed test when the listing is missing",
      law: "verification-files-follow-file-role",
      history: { constructed: "changed test listed without a head listing" },
      driver: (_plan, observe) => {
        observe("verificationFiles", []);
      },
    },
  ],
});
