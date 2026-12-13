/**
 * This oracle owns the promise that deterministic risk signals follow a changed file's role: test
 * files and docs do not raise path-based risks, and comment-only edits do not raise the auth
 * keyword risk. It checks `Facts.risks` from `analyzePr` and the arrays from
 * `detectPublicApiChanges` and `detectOverEngineeringSignals`, and owns `file-roles.ts`.
 *
 * ```ts
 * analyzePr(prTouching("pkg/cmd/auth/auth_config_test.go")) // → no auth-permission signal
 * analyzePr(prTouching("docs/designs/70-error-security-test.md")) // → no auth-permission signal
 * analyzePr(prEditingOnlyComments("pkg/auth/credential.go")) // → no auth-permission signal
 * analyzePr(prDeleting("src/foo.ts", "src/foo.test.ts")) // → test-deletion "low", detail names src/foo.ts
 * detectPublicApiChanges([addedFile("tests/test_testing.py")], parser) // → []
 * ```
 *
 * Why does `api/spec/openapi.yaml` keep its signals while `spec/models/user_spec.rb` loses them?
 * A file is a test by its language's convention, not by a substring: `spec/` is a test directory
 * for Ruby only, `testing/` is never one, `Latest.java` does not end in `Test`, and Swift's
 * `Tests/` differs from `tests/` only in case.
 *
 * Three roles decide every rule here. A test file follows the approved per-language conventions
 * (names such as `*.test.*`, `*.spec.*`, `*.cy.*`, `*.test-d.*`, `*_test.*`, `test_*.py`,
 * `conftest.py`, `*_spec.*`, `*_unittest.*`, JVM/.NET/PHP/Swift/Haskell `*Test`, `*Tests`, `*IT`,
 * `*Spec`, `*Suite`; directories `tests/`, `test/`, `Tests/`, `__tests__/`, `e2e/`, `testdata/`,
 * `integration_test/`, `test_driver/`, `src/*Test/`, `*.Tests/`, `*.UnitTests/`,
 * `*.IntegrationTests/`, and Ruby's `spec/`). A doc file is `*.md`, `*.mdx`, `*.rst`, `*.adoc`, or
 * under `docs/`. A comment-only diff has at least one changed line, and every changed line is blank
 * or starts with `//`, `#`, `/*`, `*`, `--`, or `<!--`; the `---`/`+++` file headers of a local
 * `git diff` are not changed lines.
 *
 * For every PR, the built-in auth keyword rule raises `auth-permission` only for a file that is
 * neither a test nor a doc and whose diff is not comment-only, while a `risk.authPaths` match
 * raises it for any file. For every PR, `config-env` from a `config/` directory or an added
 * environment reference, and `db-migration`, are raised only for files that are neither tests nor
 * docs; a comment-only diff still raises both. For every PR, `test-insufficient` counts only code
 * files (not tests, docs, `.github/**`, or yml/yaml/json/toml/ini/cfg data), fires at 50 such lines
 * when no test file changed, and cites only code files. For every deleted test file,
 * `test-deletion` is `low` and names the implementations when a non-test, non-doc file with the same
 * subject (the name without its test marker and extension; a dotfile such as `.engine` has no
 * extension) is deleted in the same PR, and `high`
 * otherwise. For every added file, `detectPublicApiChanges` and the unused-export rule of
 * `detectOverEngineeringSignals` emit nothing for a test file. All of these rest on
 * docs/DEVELOPMENT.md §4.2 and the decision recorded in each law's authority. A break shows up as
 * a high-severity signal on a test or doc, or as a missing signal on production code.
 *
 * The model reads each history's construction: the directory, the naming convention, the
 * extension, the stem, and the content kind. It never matches the rendered path, so it shares no
 * glob with production. Constructed histories enter each test directory and naming convention,
 * each doc extension, each look-alike, each comment syntax with and without file headers, a hunk
 * with no changed line, each data extension, and the deletion pairings, dotfiles included; the driver records every signal of the law's kind with its severity, title, detail,
 * and evidence, and the check compares them exactly.
 *
 * Limits: roles come from paths and diff lines only, so Rust inline `#[cfg(test)]` modules are not
 * tests here; `test-deletion` pairs by file name, so a test named after a different subject stays
 * `high`. Rendered paths use four stems and up to five files per PR.
 */

import { differs, type Observation, oracleProperty, pass, violation } from "@tanstack/oracles";
import fc from "fast-check";
import {
  analyzePr,
  createTreeSitterCodeParser,
  detectOverEngineeringSignals,
  detectPublicApiChanges,
} from "../../src/core/analyze/index.js";
import type { FactRiskSignal, PrData } from "../../src/core/schemas/index.js";
import {
  ALL_FLAVORS,
  EXPORT_FLAVORS,
  type ExpectedRisk,
  expectedRisks,
  exportFileArbitrary,
  GUARDED_AUTH_PATHS,
  hasAuthKeyword,
  isCodeFile,
  isCommentOnly,
  isDocFile,
  isTestFile,
  type Prefix,
  type RoleFile,
  type RolePlan,
  renderExportSource,
  renderedStem,
  renderPatch,
  renderPath,
  roleFile,
  rolePlanArbitrary,
  splitFlavor,
} from "./file-roles-model.js";

const parser = await createTreeSitterCodeParser();

const DECISION =
  "docs/DEVELOPMENT.md §4.2; issue #32; Decision by Kei-naga (GitHub Kei-naga), 2026-12-13";
const AUTHORITY_AUTH = `${DECISION}: the built-in auth keyword rule skips test files, doc files, and comment-only diffs; an explicit risk.authPaths match always fires`;
const AUTHORITY_CONFIG = `${DECISION}: config-env from config/ paths and added environment references skips test and doc files; .env files are covered by the analyze-pr oracle`;
const AUTHORITY_DB = `${DECISION}: db-migration skips test and doc files and still fires on comment-only edits`;
const AUTHORITY_INSUFFICIENT = `${DECISION}: test-insufficient counts and cites only code files (not tests, docs, .github/**, yml/yaml/json/toml/ini/cfg)`;
const AUTHORITY_DELETION = `${DECISION}: a deleted test whose implementation (same subject, non-test, non-doc) is deleted in the same PR is downgraded to low and names it`;
const AUTHORITY_API = `${DECISION}: public-api skips test files`;
const AUTHORITY_UNUSED = `${DECISION}: the unused-export rule skips test files, under the same test-file conventions as analyzePr`;
const ROLE_LIMITS =
  "Paths come from 18 root directories, 8 areas, 4 stems, and the approved naming conventions of 29 extensions, plus extensionless dotfiles; up to 5 files per PR.";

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
  "Foo.Tests",
  "Foo.UnitTests",
  "Foo.IntegrationTests",
];
const TEST_FLAVORS = ALL_FLAVORS.filter((flavor) => splitFlavor(flavor).naming !== "plain");
const DOC_EXTS = ["md", "mdx", "rst", "adoc"] as const;
const DATA_EXTS = ["yml", "yaml", "json", "toml", "ini", "cfg"] as const;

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
    schemaVersion: 1,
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

function constructed(list: ReadonlyArray<Construction>) {
  return list.map(({ state, plan }) => ({
    name: state,
    enters: [state],
    build: (): RolePlan => plan,
  }));
}

function reachedFrom(
  list: ReadonlyArray<Construction>,
  predicates: Record<string, (plan: RolePlan) => boolean>,
) {
  return (plan: RolePlan): Array<string> =>
    list.map(({ state }) => state).filter((state) => predicates[state]?.(plan) === true);
}

const anyFile = (plan: RolePlan, test: (file: RoleFile) => boolean): boolean =>
  plan.files.some(test);
const plainRole = (file: RoleFile): boolean => !isTestFile(file) && !isDocFile(file);

// ---------------------------------------------------------------------------------------------
// Law: auth-permission follows the file's role.
// ---------------------------------------------------------------------------------------------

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
  { state: "auth skipped in docs dir", plan: one({ prefix: "docs", area: "auth" }) },
  { state: "auth fires in non-ruby spec dir", plan: one({ prefix: "spec", area: "auth" }) },
  { state: "auth fires in testing dir", plan: one({ prefix: "testing", area: "auth" }) },
  {
    state: "auth fires for Latest.java",
    plan: one({ area: "auth", stem: "latest", flavor: "java:plain" }),
  },
  { state: "auth fires for keyword stem", plan: one({ stem: "security" }) },
  ...(["added", "modified", "deleted"] as const).map((status) => ({
    state: `auth skipped for comment-only ${status}`,
    plan: one({ area: "auth", content: "comment", status }),
  })),
  {
    state: "auth skipped for hash comments",
    plan: one({ area: "auth", content: "comment", flavor: "py:plain" }),
  },
  {
    state: "auth skipped for dash comments",
    plan: one({ area: "auth", content: "comment", flavor: "sql:plain" }),
  },
  {
    state: "auth skipped for comment-only with diff headers",
    plan: one({ area: "auth", content: "headed-comment" }),
  },
  { state: "auth fires for mixed diff", plan: one({ area: "auth", content: "mixed" }) },
  { state: "auth fires for context-only hunk", plan: one({ area: "auth", content: "context" }) },
  { state: "auth fires without patch", plan: one({ area: "auth", content: "none" }) },
  { state: "auth paths fire for test", plan: one({ area: "guarded", flavor: "ts:dot-test" }) },
  { state: "auth paths fire for doc", plan: one({ area: "guarded", flavor: "md:plain" }) },
  { state: "auth paths fire for comment-only", plan: one({ area: "guarded", content: "comment" }) },
];

const keywordFile = (file: RoleFile): boolean => hasAuthKeyword(file) && file.area !== "guarded";
const flavorOf = (file: RoleFile) => splitFlavor(file.flavor);

const AUTH_PREDICATES: Record<string, (plan: RolePlan) => boolean> = {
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
  "auth skipped in docs dir": (plan) => anyFile(plan, (f) => keywordFile(f) && f.prefix === "docs"),
  "auth fires in non-ruby spec dir": (plan) =>
    anyFile(plan, (f) => keywordFile(f) && plainRole(f) && f.prefix === "spec"),
  "auth fires in testing dir": (plan) =>
    anyFile(plan, (f) => keywordFile(f) && plainRole(f) && f.prefix === "testing"),
  "auth fires for Latest.java": (plan) =>
    anyFile(plan, (f) => keywordFile(f) && f.stem === "latest" && f.flavor === "java:plain"),
  "auth fires for keyword stem": (plan) =>
    anyFile(
      plan,
      (f) =>
        plainRole(f) &&
        f.area !== "auth" &&
        f.area !== "guarded" &&
        hasAuthKeyword(f) &&
        !isCommentOnly(f),
    ),
  ...Object.fromEntries(
    (["added", "modified", "deleted"] as const).map((status) => [
      `auth skipped for comment-only ${status}`,
      (plan: RolePlan) =>
        anyFile(
          plan,
          (f) => keywordFile(f) && plainRole(f) && isCommentOnly(f) && f.status === status,
        ),
    ]),
  ),
  "auth skipped for hash comments": (plan) =>
    anyFile(
      plan,
      (f) =>
        keywordFile(f) &&
        plainRole(f) &&
        isCommentOnly(f) &&
        ["py", "rb", "exs", "yml", "yaml", "toml", "ini", "cfg"].includes(flavorOf(f).ext),
    ),
  "auth skipped for dash comments": (plan) =>
    anyFile(
      plan,
      (f) =>
        keywordFile(f) &&
        plainRole(f) &&
        isCommentOnly(f) &&
        ["sql", "hs"].includes(flavorOf(f).ext),
    ),
  "auth skipped for comment-only with diff headers": (plan) =>
    anyFile(plan, (f) => keywordFile(f) && plainRole(f) && f.content === "headed-comment"),
  "auth fires for mixed diff": (plan) =>
    anyFile(plan, (f) => keywordFile(f) && plainRole(f) && f.content === "mixed"),
  "auth fires for context-only hunk": (plan) =>
    anyFile(plan, (f) => keywordFile(f) && plainRole(f) && f.content === "context"),
  "auth fires without patch": (plan) =>
    anyFile(plan, (f) => keywordFile(f) && plainRole(f) && f.content === "none"),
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
      "For every PR, the built-in auth keyword rule raises auth-permission only for a file that is neither a test nor a doc and whose diff is not comment-only, while a risk.authPaths match raises it for any file.",
    authority: AUTHORITY_AUTH,
    limits: ROLE_LIMITS,
  },
  histories: {
    arbitrary: rolePlanArbitrary,
    runs: 100,
    fixedSeeds: [42],
    states: AUTH_CASES.map((c) => c.state),
    constructed: constructed(AUTH_CASES),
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
];

const CONFIG_PREDICATES: Record<string, (plan: RolePlan) => boolean> = {
  "config dir fires": (plan) => anyFile(plan, (f) => f.area === "config" && plainRole(f)),
  "config dir fires for comment-only": (plan) =>
    anyFile(plan, (f) => f.area === "config" && plainRole(f) && isCommentOnly(f)),
  "config dir skipped for test": (plan) =>
    anyFile(plan, (f) => f.area === "config" && isTestFile(f)),
  "config dir skipped for doc": (plan) =>
    anyFile(plan, (f) => f.area === "config" && !isTestFile(f) && isDocFile(f)),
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
    anyFile(plan, (f) => f.content === "env" && f.status !== "deleted" && isTestFile(f)),
  "env reference skipped for doc": (plan) =>
    anyFile(
      plan,
      (f) => f.content === "env" && f.status !== "deleted" && !isTestFile(f) && isDocFile(f),
    ),
  "env reference removed only": (plan) =>
    anyFile(
      plan,
      (f) => f.content === "env" && f.status === "deleted" && plainRole(f) && f.area !== "config",
    ),
};

oracleProperty({
  id: "config-env-follows-file-role",
  owns: ["src/core/analyze/analyze-pr.ts", "src/core/analyze/file-roles.ts"],
  law: {
    statement:
      "For every PR, config-env from a config/ directory or an added environment reference is raised only for files that are neither tests nor docs, and a comment-only diff in config/ still raises it.",
    authority: AUTHORITY_CONFIG,
    limits: `${ROLE_LIMITS} .env files are judged by the analyze-pr oracle.`,
  },
  histories: {
    arbitrary: rolePlanArbitrary,
    runs: 100,
    fixedSeeds: [42],
    states: CONFIG_CASES.map((c) => c.state),
    constructed: constructed(CONFIG_CASES),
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

const DB_PREDICATES: Record<string, (plan: RolePlan) => boolean> = {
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
    anyFile(plan, (f) => flavorOf(f).ext === "sql" && flavorOf(f).naming !== "plain"),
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
    constructed: constructed(DB_CASES),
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
  ...[...DOC_EXTS, ...DATA_EXTS].map((ext) => ({
    state: `non-code ext ${ext} not counted`,
    plan: many(
      { additions: 40, deletions: 0 },
      { additions: 40, deletions: 0, flavor: `${ext}:plain` },
    ),
  })),
  {
    state: "docs dir not counted",
    plan: many({ additions: 40, deletions: 0 }, { additions: 40, deletions: 0, prefix: "docs" }),
  },
  {
    state: "github dir not counted",
    plan: many(
      { additions: 40, deletions: 0 },
      { additions: 40, deletions: 0, area: "github-scripts" },
    ),
  },
  {
    state: "evidence cites code only",
    plan: many({ ...code25 }, { ...code25, stem: "latest" }, { flavor: "md:plain" }),
  },
];

const codeLines = (plan: RolePlan): number =>
  plan.files.filter(isCodeFile).reduce((sum, f) => sum + f.additions + f.deletions, 0);
const noTests = (plan: RolePlan): boolean => !plan.files.some(isTestFile);
const nonCodeTipsOver = (plan: RolePlan, test: (f: RoleFile) => boolean): boolean =>
  noTests(plan) &&
  codeLines(plan) < 50 &&
  codeLines(plan) +
    plan.files
      .filter((f) => !isCodeFile(f) && test(f))
      .reduce((s, f) => s + f.additions + f.deletions, 0) >=
    50;

const INSUFFICIENT_PREDICATES: Record<string, (plan: RolePlan) => boolean> = {
  "code at 50 fires": (plan) => noTests(plan) && codeLines(plan) === 50,
  "code at 49 silent": (plan) => noTests(plan) && codeLines(plan) === 49,
  "test file silences": (plan) => !noTests(plan) && codeLines(plan) >= 50,
  ...Object.fromEntries(
    [...DOC_EXTS, ...DATA_EXTS].map((ext) => [
      `non-code ext ${ext} not counted`,
      (plan: RolePlan) => nonCodeTipsOver(plan, (f) => flavorOf(f).ext === ext),
    ]),
  ),
  "docs dir not counted": (plan) => nonCodeTipsOver(plan, (f) => f.prefix === "docs"),
  "github dir not counted": (plan) => nonCodeTipsOver(plan, (f) => f.area.startsWith("github-")),
  "evidence cites code only": (plan) =>
    noTests(plan) && codeLines(plan) >= 50 && plan.files.some((f) => !isCodeFile(f)),
};

oracleProperty({
  id: "test-insufficient-counts-code-files",
  owns: ["src/core/analyze/analyze-pr.ts", "src/core/analyze/file-roles.ts"],
  law: {
    statement:
      "For every PR, test-insufficient fires iff the included code files (not tests, docs, .github/**, or yml/yaml/json/toml/ini/cfg data) change at least 50 lines and no test file changed, and it cites only those code files.",
    authority: AUTHORITY_INSUFFICIENT,
    limits: ROLE_LIMITS,
  },
  histories: {
    arbitrary: rolePlanArbitrary,
    runs: 100,
    fixedSeeds: [42],
    states: INSUFFICIENT_CASES.map((c) => c.state),
    constructed: constructed(INSUFFICIENT_CASES),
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

const DELETION_CASES: ReadonlyArray<Construction> = [
  { state: "lone test deletion high", plan: one({ flavor: "ts:dot-test", status: "deleted" }) },
  ...(
    [
      ["ts:dot-test", "ts:plain"],
      ["go:underscore-test", "go:plain"],
      ["py:test-prefix", "py:plain"],
      ["java:camel-test", "java:plain"],
      ["rb:underscore-spec", "rb:plain"],
    ] as const
  ).map(([test, impl]) => ({
    state: `paired deletion low ${test}`,
    plan: many({ flavor: test, status: "deleted" }, { flavor: impl, status: "deleted" }),
  })),
  {
    state: "paired deletion in test dir low",
    plan: many(
      { prefix: "tests", flavor: "py:plain", status: "deleted" },
      { flavor: "py:plain", status: "deleted" },
    ),
  },
  {
    state: "two implementations listed",
    plan: many(
      { flavor: "ts:dot-test", status: "deleted" },
      { flavor: "ts:plain", status: "deleted" },
      { flavor: "go:plain", status: "deleted" },
    ),
  },
  {
    state: "doc namesake keeps high",
    plan: many(
      { flavor: "ts:dot-test", status: "deleted" },
      { flavor: "md:plain", status: "deleted" },
    ),
  },
  {
    state: "modified implementation keeps high",
    plan: many(
      { flavor: "ts:dot-test", status: "deleted" },
      { flavor: "ts:plain", status: "modified" },
    ),
  },
  {
    state: "other subject keeps high",
    plan: many({ flavor: "ts:dot-test", status: "deleted" }, { stem: "latest", status: "deleted" }),
  },
  {
    state: "paired dotfile deletion low",
    plan: many(
      { prefix: "tests", flavor: "dotfile:plain", status: "deleted" },
      { flavor: "dotfile:plain", status: "deleted" },
    ),
  },
  {
    state: "other dotfile keeps high",
    plan: many(
      { prefix: "tests", flavor: "dotfile:plain", status: "deleted" },
      { stem: "latest", flavor: "dotfile:plain", status: "deleted" },
    ),
  },
  {
    state: "deleted test namesake keeps high",
    plan: many(
      { flavor: "ts:dot-test", status: "deleted" },
      { flavor: "ts:dot-spec", status: "deleted" },
    ),
  },
];

const deletedTests = (plan: RolePlan): Array<RoleFile> =>
  plan.files.filter((f) => isTestFile(f) && f.status === "deleted");
const namesakes = (
  plan: RolePlan,
  test: RoleFile,
  keep: (f: RoleFile) => boolean,
): Array<RoleFile> =>
  plan.files.filter((f) => f !== test && keep(f) && renderedStem(f) === renderedStem(test));
const pairedImpls = (plan: RolePlan, test: RoleFile): Array<RoleFile> =>
  namesakes(plan, test, (f) => f.status === "deleted" && plainRole(f));

const DELETION_PREDICATES: Record<string, (plan: RolePlan) => boolean> = {
  "lone test deletion high": (plan) =>
    deletedTests(plan).some((t) => namesakes(plan, t, () => true).length === 0),
  ...Object.fromEntries(
    [
      "ts:dot-test",
      "go:underscore-test",
      "py:test-prefix",
      "java:camel-test",
      "rb:underscore-spec",
    ].map((flavor) => [
      `paired deletion low ${flavor}`,
      (plan: RolePlan) =>
        deletedTests(plan).some((t) => t.flavor === flavor && pairedImpls(plan, t).length > 0),
    ]),
  ),
  "paired deletion in test dir low": (plan) =>
    deletedTests(plan).some(
      (t) => flavorOf(t).naming === "plain" && pairedImpls(plan, t).length > 0,
    ),
  "two implementations listed": (plan) =>
    deletedTests(plan).some((t) => pairedImpls(plan, t).length >= 2),
  "doc namesake keeps high": (plan) =>
    deletedTests(plan).some(
      (t) =>
        pairedImpls(plan, t).length === 0 &&
        namesakes(plan, t, (f) => f.status === "deleted" && !isTestFile(f) && isDocFile(f)).length >
          0,
    ),
  "modified implementation keeps high": (plan) =>
    deletedTests(plan).some(
      (t) =>
        pairedImpls(plan, t).length === 0 &&
        namesakes(plan, t, (f) => f.status !== "deleted" && plainRole(f)).length > 0,
    ),
  "other subject keeps high": (plan) =>
    deletedTests(plan).some(
      (t) =>
        pairedImpls(plan, t).length === 0 &&
        plan.files.some(
          (f) => f.status === "deleted" && plainRole(f) && renderedStem(f) !== renderedStem(t),
        ),
    ),
  "paired dotfile deletion low": (plan) =>
    deletedTests(plan).some(
      (t) => flavorOf(t).ext === "dotfile" && pairedImpls(plan, t).length > 0,
    ),
  "other dotfile keeps high": (plan) =>
    deletedTests(plan).some(
      (t) =>
        flavorOf(t).ext === "dotfile" &&
        pairedImpls(plan, t).length === 0 &&
        plan.files.some(
          (f) =>
            f.status === "deleted" &&
            plainRole(f) &&
            flavorOf(f).ext === "dotfile" &&
            renderedStem(f) !== renderedStem(t),
        ),
    ),
  "deleted test namesake keeps high": (plan) =>
    deletedTests(plan).some(
      (t) =>
        pairedImpls(plan, t).length === 0 &&
        namesakes(plan, t, (f) => f.status === "deleted" && isTestFile(f)).length > 0,
    ),
};

oracleProperty({
  id: "test-deletion-pairs-implementation",
  owns: ["src/core/analyze/analyze-pr.ts", "src/core/analyze/file-roles.ts"],
  law: {
    statement:
      "For every deleted test file, test-deletion is low and names the deleted implementations when a non-test, non-doc file with the same subject is deleted in the same PR, and high without detail otherwise.",
    authority: AUTHORITY_DELETION,
    limits: `${ROLE_LIMITS} Pairing is by file name only.`,
  },
  histories: {
    arbitrary: rolePlanArbitrary,
    runs: 100,
    fixedSeeds: [42],
    states: DELETION_CASES.map((c) => c.state),
    constructed: constructed(DELETION_CASES),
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
      history: { constructed: "paired deletion low ts:dot-test" },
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
// Laws: public-api and the unused-export rule skip test files.
// ---------------------------------------------------------------------------------------------

interface ExportPlan {
  file: RoleFile;
}

const exportPlanArbitrary: fc.Arbitrary<ExportPlan> = fc.record({ file: exportFileArbitrary });
const exportPlan = (file: Partial<RoleFile>): ExportPlan => ({
  file: roleFile({ status: "added", additions: 3, deletions: 0, ...file }),
});

const EXPORT_TEST_FLAVORS = EXPORT_FLAVORS.filter(
  (flavor) => splitFlavor(flavor).naming !== "plain",
);
const EXPORT_CASES: ReadonlyArray<{ state: string; plan: ExportPlan }> = [
  ...EXPORT_TEST_FLAVORS.map((flavor) => ({
    state: `export skipped for test naming ${flavor}`,
    plan: exportPlan({ flavor }),
  })),
  ...TEST_PREFIXES.map((prefix) => ({
    state: `export skipped in test dir ${prefix}`,
    plan: exportPlan({ prefix, flavor: "py:plain" }),
  })),
  { state: "export flagged in plain file", plan: exportPlan({ flavor: "go:plain" }) },
  { state: "export flagged in non-ruby spec dir", plan: exportPlan({ prefix: "spec" }) },
  { state: "export flagged in docs dir", plan: exportPlan({ prefix: "docs", flavor: "rs:plain" }) },
];

function exportReached(plan: ExportPlan): Array<string> {
  const { file } = plan;
  const { naming } = splitFlavor(file.flavor);
  const states: Array<string> = [];
  if (naming !== "plain") states.push(`export skipped for test naming ${file.flavor}`);
  if (TEST_PREFIXES.includes(file.prefix)) states.push(`export skipped in test dir ${file.prefix}`);
  if (!isTestFile(file)) {
    if (file.prefix === "") states.push("export flagged in plain file");
    if (file.prefix === "spec") states.push("export flagged in non-ruby spec dir");
    if (file.prefix === "docs") states.push("export flagged in docs dir");
  }
  return states;
}

// The signal a detector emits for a file that is not a test; the model and the calibration share it.
function exportSignal(file: RoleFile, kind: "public-api" | "over-engineering"): ExpectedRisk {
  const path = renderPath(file);
  const { name } = renderExportSource(file);
  return kind === "public-api"
    ? {
        kind,
        severity: "medium",
        title: `Public API export added in ${path}`,
        detail: `Added: ${name}`,
        evidence: [path],
      }
    : {
        kind,
        severity: "low",
        title: `Unused new export in ${path}`,
        detail: `Unused exports: ${name}`,
        evidence: [path],
      };
}

function exportExpected(
  plan: ExportPlan,
  kind: "public-api" | "over-engineering",
): Array<ExpectedRisk> {
  return isTestFile(plan.file) ? [] : [exportSignal(plan.file, kind)];
}

function driveExport(
  plan: ExportPlan,
  observe: (checkpoint: string, value: unknown) => void,
  detect: "public-api" | "over-engineering",
): void {
  const path = renderPath(plan.file);
  const { content } = renderExportSource(plan.file);
  const changed = [{ path, status: "added" as const, headContent: content }];
  try {
    const risks =
      detect === "public-api"
        ? detectPublicApiChanges(changed, parser)
        : detectOverEngineeringSignals([{ path, content }], changed, parser);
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
  constructed: EXPORT_CASES.map(({ state, plan }) => ({
    name: state,
    enters: [state],
    build: (): ExportPlan => plan,
  })),
};
const EXPORT_LIMITS =
  "One added TS/TSX/JS/Python/Go/Rust file per history, named after the approved conventions.";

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
      "For every added file, detectPublicApiChanges emits a public-api signal for its new export iff the file is not a test file.",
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
        observe("risks", [exportSignal(plan.file, "public-api")]);
      },
    },
  ],
});

oracleProperty({
  id: "unused-export-skips-test-files",
  owns: ["src/core/analyze/over-engineering.ts", "src/core/analyze/file-roles.ts"],
  law: {
    statement:
      "For every added file whose new export nothing references, detectOverEngineeringSignals emits an unused-export signal iff the file is not a test file.",
    authority: AUTHORITY_UNUSED,
    limits: EXPORT_LIMITS,
  },
  histories: EXPORT_HISTORIES,
  model: (plan) => exportExpected(plan, "over-engineering"),
  reached: exportReached,
  driver: (plan, observe) => driveExport(plan, observe, "over-engineering"),
  check: (_plan, observations, expected) =>
    checkExport("over-engineering", "unused-export-skips-test-files", observations, expected),
  calibrations: [
    {
      name: "rejects an unused-export signal for a pytest module",
      law: "unused-export-skips-test-files",
      history: { constructed: "export skipped for test naming py:test-prefix" },
      driver: (plan, observe) => {
        observe("risks", [exportSignal(plan.file, "over-engineering")]);
      },
    },
  ],
});
