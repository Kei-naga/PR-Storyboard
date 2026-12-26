/**
 * This oracle owns `analyzePr`'s promise to show where a PR weakens or rewrites its own
 * verification, checked on the five verification-change kinds in the `Facts.risks` that
 * `analyzePr(pr)` returns. It owns `src/core/analyze/verification-changes.ts`.
 *
 * ```ts
 * analyzePr(pr("src/m0.test.ts", "-it('a', run)", "+it.skip('a', run)"))
 * // → test-disabled (high): one disabling marker more on the added side
 * analyzePr(pr("src/m0.test.ts", "-expect(result).toBe(1);"))
 * // → assertion-removed (medium): fewer assertions than before
 * analyzePr(pr("src/m0.test.ts", "-expect(result).toBe(1);", "+expect(result).toBe(2);"))
 * // → expectation-changed (low): same count, different expectation
 * analyzePr(pr(twentyRemovedLinesIn("src/__snapshots__/m0.test.ts.snap")))
 * // → snapshot-bulk-update (medium), although the snapshot itself is noise
 * analyzePr(pr("src/m0.ts", "+// @ts-ignore")) // → check-suppressed (medium)
 * ```
 *
 * Why does moving `it.skip(...)` to another line of the same test raise nothing, while rewriting
 * `toBe(1)` to `toBe(2)` raises a signal although no assertion disappeared? Every rule here
 * compares the two sides of one file's diff. A marker that is removed on one line and added on
 * another is a move, not a change, so the disabling and suppression rules fire only on a net
 * increase, and the assertion rule fires on a net decrease. An assertion rewritten in place keeps
 * the count, so it is reported apart, as a changed promise rather than a weakened one: an intended
 * change of the specification has the same shape, and only a person can tell them apart.
 *
 * Three parts decide each signal. The role says which files a rule reads: the disabling and
 * assertion rules read included test-code files that remain at head (a deleted test is
 * `test-deletion`'s business), the suppression rule reads every included file that is not a doc,
 * production code and tests alike, and the snapshot rule reads every snapshot path, noise or not.
 * The sides are the added and removed lines after the first hunk header; context lines and
 * the `---`/`+++` file headers before it are neither. A file whose patch GitHub omitted still
 * tells the snapshot rule how many lines it lost; the other rules see no line in it. The catalog
 * is the approved list of markers: disabling (`.skip`, `.only`, `.fails`, `.todo` on
 * `it`/`test`/`describe`/`suite`/`bench`, `xit`, `xtest`, `xdescribe`, `fit`, `fdescribe` called
 * as functions, never as methods such as `model.fit(`, pytest's `skip`/`skipif`/`xfail`,
 * `@unittest.skip`, `skipTest`, Go's `t.Skip`/`t.Skipf`/`t.SkipNow`, Rust's `#[ignore]`,
 * `@Disabled`, `@Ignore`), assertions (`expect(`, `assert` alone or called, its methods such as
 * `assert.strictEqual(`, and its CamelCase and snake-case forms such as `assertEquals(` and
 * `assert_eq!(`, Go's `t.Error`/`t.Errorf`/`t.Fatal`/`t.Fatalf`/`t.Fail`/`t.FailNow`,
 * `require.`, `XCTAssert`, `.should`), and suppressions (`@ts-ignore`, `@ts-expect-error`,
 * `@ts-nocheck`, `eslint-disable`, `biome-ignore`, `# noqa`, `# type: ignore`, `pylint: disable`,
 * `#[allow(`, `#![allow(`, `//nolint`, `@SuppressWarnings`, `c8 ignore`, `istanbul ignore`).
 * The place on the line decides whether a marker counts. Disabling markers and assertions count
 * only in code: never inside a string, a template, a regex literal, or a comment (`//`, a block
 * comment, a `#` that opens a comment, a line that continues a block comment with `*`). So a
 * fixture that quotes `"it.only(...)"` raises nothing, and commenting an assertion out removes it.
 * Suppressions count as directives right after the `//`, `/*`, or `#` that opens a comment, as the
 * tools that read them require, or as the code attributes `#[allow(`, `#![allow(`, and
 * `@SuppressWarnings`; a suppression quoted in a string, a regex, or comment prose is data.
 *
 * For every PR, `test-disabled` fires for an included test-code file that remains at head iff its
 * added lines hold more disabling markers than its removed lines. For every such file,
 * `assertion-removed` fires iff its removed lines hold more assertions than its added lines, and
 * otherwise `expectation-changed` fires iff some removed assertion, trimmed, has no equal among the
 * added ones. For every PR, `snapshot-bulk-update` fires once iff the snapshot paths lose at least
 * 20 lines in all, citing each snapshot path that lost one. For every PR, `check-suppressed` fires
 * for an included non-doc file iff its added lines hold more suppressions than its removed lines.
 * Each signal carries its counts as numbers and cites its file; the order of `pr.files` does not
 * change the result. All rest on docs/adr/0016-mapping-behavior-to-verification.md and the
 * decision in each law's authority. A break shows up as a skipped test or a deleted assertion
 * that the board does not flag, or as a flag on a line that only moved.
 *
 * The model reads each history's construction: each file's role, status, and lines, where every
 * line is drawn from a catalog by kind. It never matches the rendered text, so a rule that
 * production gets wrong in its patterns shows up as a missing or extra signal. Neutral lines are
 * look-alikes (`skipped = true`, `assertion_count = 0`, `it('works', ...)`, `# type: str`) and
 * markers out of place (`"it.only('a', run);"` in a string, `// expect(result).toBe(1);`,
 * `/\beslint-disable/` in a regex); catalog markers also sit beside strings and comments that
 * hold `//` or `#`, and beside a division (`a / b`) that is not a regex. The
 * driver renders a unified diff for each file, runs `analyzePr` on the files and on their
 * reverse, and records the verification-change signals of both runs.
 *
 * Limits: one marker kind per line, from the catalog above, with or without leading spaces; each
 * line is read alone, so a string or a block comment that spans lines (a Python docstring, a
 * multi-line template) is read as code past its first line; a directive later in a comment, as in
 * flake8's `# reason  # noqa`, is prose; up to 4 files of 32 lines each;
 * paths from fixed shapes per role, whose classification is owned by
 * risk-file-roles.oracle.test.ts and analyze-pr.oracle.test.ts.
 */

import { differs, type Observation, oracleProperty, pass, violation } from "@tanstack/oracles";
import fc from "fast-check";
import { analyzePr } from "../../src/core/analyze/index.js";
import type { FactRiskSignal, PrData } from "../../src/core/schemas/index.js";

const DECISION =
  "docs/adr/0016-mapping-behavior-to-verification.md; issue #46; Decision by Kei-naga (GitHub Kei-naga), 2026-12-16";
const PLACE =
  "Decision by Kei-naga (GitHub Kei-naga), 2026-12-16: disabling markers and assertions count only in code, outside strings, templates, regex literals and comments; suppressions count only as directives right after the opener of a comment or as the code attributes #[allow(, #![allow( and @SuppressWarnings";
const AUTHORITY_DISABLED = `${DECISION}; ${PLACE}: test-disabled (high) fires for an included test-code file that remains at head when its added lines hold more disabling markers than its removed lines; issue #172; Decision by Kei-naga (GitHub Kei-naga), 2026-12-26: a signal carries values, not sentences: the added and removed counts are numbers`;
const AUTHORITY_ASSERTIONS = `${DECISION}; ${PLACE}: in the same files, assertion-removed (medium) fires when removed lines hold more assertions than added lines; otherwise a rewritten assertion is expectation-changed (low), a change of promise, not a weakening; issue #172; Decision by Kei-naga (GitHub Kei-naga), 2026-12-26: a signal carries values, not sentences: the added and removed counts are numbers`;
const AUTHORITY_SNAPSHOTS = `${DECISION}: snapshot-bulk-update (medium) fires when snapshot paths, noise or not, lose at least 20 lines in all`;
const AUTHORITY_SUPPRESSED = `${DECISION}; ${PLACE}: check-suppressed (medium) fires for an included file that is not a doc, production code and tests alike, when its added lines hold more suppression comments than its removed lines; issue #172; Decision by Kei-naga (GitHub Kei-naga), 2026-12-26: a signal carries values, not sentences: the added and removed counts are numbers`;
const AUTHORITY_ORDER =
  "docs/adr/0005-deterministic-shallow-analysis.md; docs/adr/0010-test-strategy.md: analysis does not depend on the order of its input files; issue #172; Decision by Kei-naga (GitHub Kei-naga), 2026-12-26: a signal is told apart and ordered by its kind and its target, since it has no title";
const LIMITS =
  "One catalog marker kind per line, with or without leading spaces; each line read alone, so a string or block comment that spans lines is code past its first line; up to 4 files of 32 lines; paths from fixed shapes per role (their classification is owned by risk-file-roles.oracle.test.ts and analyze-pr.oracle.test.ts).";

const VERIFICATION_KINDS: ReadonlySet<string> = new Set([
  "test-disabled",
  "assertion-removed",
  "expectation-changed",
  "snapshot-bulk-update",
  "check-suppressed",
]);
const SNAPSHOT_THRESHOLD = 20;
const MAX_FILES = 4;
const MAX_LINES = 32;

// ---------------------------------------------------------------------------------------------
// The catalog: the approved markers, one kind per line. The model reads the kind, never the text.
// ---------------------------------------------------------------------------------------------

const CATALOG = {
  disable: [
    "it.skip('a', () => {",
    "test.only('a', run);",
    "describe.skip('suite', () => {",
    "it.fails('a', run);",
    "test.todo('a');",
    "xit('a', () => {",
    "xdescribe('suite', () => {",
    "fit('a', () => {",
    "@pytest.mark.skip(reason='flaky')",
    "@pytest.mark.skipif(sys.platform == 'win32', reason='x')",
    "@pytest.mark.xfail",
    "@unittest.skip('flaky')",
    "self.skipTest('flaky')",
    't.Skip("flaky")',
    "#[ignore]",
    "@Disabled",
    "@Ignore",
    "xtest('a', run);",
    "fdescribe('suite', () => {",
    "suite.only('suite', () => {",
    "bench.todo('b');",
    't.Skipf("needs %s", dep)',
    "t.SkipNow()",
    'const name = "a // b"; it.skip(name, run);',
    'xit("it\'s fine", () => {',
    "/* flaky */ it.skip('a', run);",
    "x = this.#y; it.skip('a', run);",
    'const s = "\\\\"; it.skip(s, run);',
  ],
  assert: [
    "expect(result).toBe(1);",
    "expect(result).toBe(2);",
    "assert result == 1",
    "assert result == 2",
    "assert_eq!(result, 1);",
    "assert!(ok);",
    "assertEquals(1, result);",
    "self.assertTrue(ok)",
    't.Errorf("got %v", result)',
    "t.Fatal(err)",
    "require.NoError(t, err)",
    "XCTAssertEqual(result, 1)",
    "result.should.equal(1);",
    "assert(ok);",
    "assert.strictEqual(result, 1);",
    "assert.Equal(t, 1, result)",
    "assert_ne!(result, 0);",
    "t.Error(err)",
    't.Fatalf("got %v", err)',
    "t.Fail()",
    "t.FailNow()",
    'expect(parse("x // y")).toBe(1);',
    "assert a / b == c  # rounding",
    "assert from_cache() == 1",
    "assert.equal(f(), 1);",
    "require.Equal(t, 1, x)",
    "const el = <Select<Option> />; expect(el).toBeDefined();",
    "expect(url).toMatch(/^https:\\/\\//);",
  ],
  suppress: [
    "// @ts-ignore",
    "// @ts-expect-error",
    "// @ts-nocheck",
    "// eslint-disable-next-line no-console",
    "/* eslint-disable */",
    "// biome-ignore lint/suspicious/noExplicitAny: legacy",
    "x = 1  # noqa",
    "x = f()  # type: ignore",
    "# pylint: disable=invalid-name",
    "#[allow(dead_code)]",
    "x := f() //nolint",
    '@SuppressWarnings("unchecked")',
    "/* c8 ignore next */",
    "/* istanbul ignore next */",
    "#![allow(clippy::all)]",
    'const url = "http://x"; // @ts-ignore',
    "run(); /* eslint-disable-line */",
    "x = a / b  # noqa",
  ],
  neutral: [
    "const result = run();",
    "it('works', () => {",
    "describe('suite', () => {",
    "skipped = true",
    "assertion_count = 0",
    "expectations = load()",
    "ignore_list = []",
    "allow = true",
    "x: int = 1  # type: str",
    "// explains why the retry exists",
    't.Log("ok")',
    "return value;",
    "suite('suite', () => {",
    "bench('b', run);",
    't.Logf("%v", x)',
    "assertion = check()",
    "assertions_for(case)",
    "chat.Skip(msg)",
    "model.fit(X, y)",
    "-- keeps order",
    "const fixture = \"it.only('a', run);\";",
    "const line = 'xit(\"a\")';",
    "const src = `@pytest.mark.skip`;",
    "// it.only was removed here",
    "# @pytest.mark.skip is not used here",
    " * it.skip is reported as test-disabled",
    "const R = /it.skip/;",
    "const R = /[/]it.skip/;",
    "run(a, /it.skip/);",
    "const opts = { re: /it.skip/ };",
    "const list = [/it.only/];",
    "if (!/it.skip/.test(s)) return;",
    "ok = ready && /it.skip/.test(s);",
    "ok = ready || /it.skip/.test(s);",
    "re = flag ? /it.skip/ : null;",
    "return /it.only/.test(line);",
    "/it.skip/.test(line) && run();",
    // Escaped so that no tool reading this file sees a template or comment left open.
    "const src = \u0060it.skip('a', run);",
    "\u002F* it.only('a', run);",
    "x = total \u002F* it.only('a', run);",
    "const R = /[a/]it.skip/;",
    "const R = /a\\/it.skip/;",
    "const R = /[\\]/]it.skip/;",
    'const s = "say \\"it.skip(\\" here";',
    '/* t.Skip("x") */ run();',
    'const doc = "expect(result).toBe(1);";',
    "// expect(result).toBe(1);",
    "# assert result == 1",
    "if (/assert result/.test(line)) count++;",
    // Declaring `assert` checks nothing; each declaration on a line is silent on its own.
    'import assert from "node:assert"; import { strict as assert, assert as ok } from "node:assert";',
    "const assert = require('assert'); const assert  = require('assert'); const p = require.resolve('./a'), c = require.context('./b'); export { assert // strict",
    "\tassert := assert.New(t); r := require.New(t)",
    // A `/` after `=>`, `{` or `;` opens a regex literal.
    "const f = (s) => /it.skip/.test(s); if (x) { /it.only/.test(s); } run(); /@SuppressWarnings/.test(s);",
    '"find": "eslint-disable",',
    'const msg = "add // @ts-ignore to silence";',
    "pattern = '# noqa'",
    "const R = /\\beslint-disable|@SuppressWarnings\\b/;",
    "const doc = `/* istanbul ignore next */`;",
    " * suppressions such as `@ts-ignore` are flagged",
    "// prefer a fix over eslint-disable",
    "x = 1  # do not add noqa here",
    ' * analyzePr(pr("src/m0.ts", "+// @ts-ignore"))',
    "// write `# noqa` only with a reason",
    " * `#[allow(`, `//nolint`, `# type: ignore`",
  ],
} as const;

type LineKind = keyof typeof CATALOG;
// Every variant of the longest list is reachable; shorter lists wrap around.
const MAX_VARIANT = Math.max(...Object.values(CATALOG).map((list) => list.length)) - 1;
type Sign = "+" | "-" | " ";
type Role = "test" | "code" | "doc" | "snapshot" | "noise-test" | "noise-code";
type Status = "modified" | "added" | "deleted" | "renamed";

interface LinePlan {
  sign: Sign;
  kind: LineKind;
  variant: number;
  indent: boolean;
}

// How the diff reaches analyzePr: a bare hunk, with `---`/`+++` file headers before it, or with
// the patch omitted, as GitHub does for large diffs (the line counts stay).
type Form = "plain" | "headers" | "omitted";

interface FilePlan {
  role: Role;
  shape: number;
  status: Status;
  form: Form;
  lines: Array<LinePlan>;
}

interface Plan {
  files: Array<FilePlan>;
}

const ROLES: ReadonlyArray<Role> = ["test", "code", "doc", "snapshot", "noise-test", "noise-code"];
const KINDS: ReadonlyArray<LineKind> = ["neutral", "disable", "assert", "suppress"];

const lineArb: fc.Arbitrary<LinePlan> = fc.record({
  sign: fc.constantFrom<Sign>("+", "-", " "),
  kind: fc.constantFrom<LineKind>(...KINDS),
  variant: fc.nat({ max: MAX_VARIANT }),
  indent: fc.boolean(),
});

const fileArb: fc.Arbitrary<FilePlan> = fc.record({
  role: fc.constantFrom<Role>(...ROLES),
  shape: fc.nat({ max: 2 }),
  status: fc.constantFrom<Status>("modified", "added", "deleted", "renamed"),
  form: fc.constantFrom<Form>("plain", "headers", "omitted"),
  lines: fc.array(lineArb, { maxLength: MAX_LINES }),
});

const planArb: fc.Arbitrary<Plan> = fc.record({
  files: fc.array(fileArb, { maxLength: MAX_FILES }),
});

// ---------------------------------------------------------------------------------------------
// Rendering: what the grammar means, shared by the model and the driver.
// ---------------------------------------------------------------------------------------------

// The path of the file at `index`: the index keeps paths distinct, the shape varies the language.
// Each shape's role is fixed by the approved conventions: `*.test.ts`, `test_*.py`, and `*_test.go`
// are test code, `*.md` and `*.rst` are docs, `*.snap` and `__snapshots__/` are snapshots,
// and `__generated__/` is noise.
function pathOf(file: FilePlan, index: number): string {
  const shapes: Record<Role, readonly [string, string, string]> = {
    test: [`src/m${index}.test.ts`, `tests/test_m${index}.py`, `pkg/m${index}_test.go`],
    code: [`src/m${index}.ts`, `app/m${index}.py`, `pkg/m${index}.go`],
    doc: [`docs/m${index}.md`, `README${index}.md`, `guide/m${index}.rst`],
    snapshot: [
      `src/__snapshots__/m${index}.test.ts.snap`,
      `tests/m${index}.snap`,
      `__snapshots__/m${index}.txt`,
    ],
    "noise-test": [
      `__generated__/m${index}.test.ts`,
      `__generated__/test_m${index}.py`,
      `__generated__/m${index}_test.go`,
    ],
    "noise-code": [
      `__generated__/m${index}.ts`,
      `__generated__/m${index}.py`,
      `__generated__/m${index}.go`,
    ],
  };
  return shapes[file.role][file.shape % 3] as string;
}

// An added file has only added lines and a deleted one only removed lines, context included: the
// status decides.
function signOf(file: FilePlan, line: LinePlan): Sign {
  if (file.status === "added") return "+";
  if (file.status === "deleted") return "-";
  return line.sign;
}

function textOf(line: LinePlan): string {
  const list = CATALOG[line.kind];
  return list[line.variant % list.length] as string;
}

function renderPatch(file: FilePlan, path: string): string | undefined {
  if (file.lines.length === 0 || file.form === "omitted") return undefined;
  const body = file.lines.map(
    (line) => `${signOf(file, line)}${line.indent ? "    " : ""}${textOf(line)}`,
  );
  const removed = body.filter((l) => !l.startsWith("+")).length;
  const added = body.filter((l) => !l.startsWith("-")).length;
  const headers = file.form === "headers" ? [`--- a/${path}`, `+++ b/${path}`] : [];
  return [...headers, `@@ -1,${removed} +1,${added} @@`, ...body].join("\n");
}

function toPr(files: ReadonlyArray<{ file: FilePlan; index: number }>): PrData {
  return {
    schemaVersion: 3,
    repo: "example/pr-storyboard",
    pullRequest: {
      number: 46,
      title: "Change tests",
      body: "",
    },
    baseSha: "1111111",
    headSha: "2222222",
    commits: [{ sha: "2222222", message: "Change tests" }],
    files: files.map(({ file, index }) => {
      const path = pathOf(file, index);
      const patch = renderPatch(file, path);
      const signs = file.lines.map((line) => signOf(file, line));
      return {
        path,
        status: file.status,
        ...(file.status === "renamed" ? { previousPath: `old/${path}` } : {}),
        additions: signs.filter((s) => s === "+").length,
        deletions: signs.filter((s) => s === "-").length,
        ...(patch !== undefined ? { patch } : {}),
      };
    }),
  };
}

// ---------------------------------------------------------------------------------------------
// The model: the expected verification-change signals, from the construction alone.
// ---------------------------------------------------------------------------------------------

interface ExpectedRisk {
  kind: string;
  severity: string;
  evidence: Array<string>;
  /** The values the kind carries. */
  [value: string]: unknown;
}

const compareUtf16 = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

// Without a patch, no line is visible: only the line counts remain.
function side(file: FilePlan, kind: LineKind, sign: "+" | "-"): Array<string> {
  if (file.form === "omitted") return [];
  return file.lines.filter((line) => line.kind === kind && signOf(file, line) === sign).map(textOf);
}

// Rule: a rewritten assertion is one removed (trimmed) with no equal left among the added ones.
function hasRewrittenAssertion(removed: ReadonlyArray<string>, added: ReadonlyArray<string>) {
  const pool = [...added];
  return removed.some((text) => {
    const at = pool.indexOf(text);
    if (at < 0) return true;
    pool.splice(at, 1);
    return false;
  });
}

function expectedRisks(plan: Plan): Array<ExpectedRisk> {
  const risks: Array<ExpectedRisk & { path?: string }> = [];
  const snapshotPaths: Array<string> = [];
  let snapshotLines = 0;
  plan.files.forEach((file, index) => {
    const path = pathOf(file, index);
    const included = file.role === "test" || file.role === "code" || file.role === "doc";
    if (file.role === "test" && file.status !== "deleted") {
      const disabledAdded = side(file, "disable", "+").length;
      const disabledRemoved = side(file, "disable", "-").length;
      if (disabledAdded > disabledRemoved) {
        risks.push({
          kind: "test-disabled",
          severity: "high",
          path,
          added: disabledAdded,
          removed: disabledRemoved,
          evidence: [path],
        });
      }
      const added = side(file, "assert", "+");
      const removed = side(file, "assert", "-");
      const counts = { added: added.length, removed: removed.length };
      if (removed.length > added.length) {
        risks.push({
          kind: "assertion-removed",
          severity: "medium",
          path,
          ...counts,
          evidence: [path],
        });
      } else if (hasRewrittenAssertion(removed, added)) {
        risks.push({
          kind: "expectation-changed",
          severity: "low",
          path,
          ...counts,
          evidence: [path],
        });
      }
    }
    if (included && file.role !== "doc") {
      const added = side(file, "suppress", "+").length;
      const removed = side(file, "suppress", "-").length;
      if (added > removed) {
        risks.push({
          kind: "check-suppressed",
          severity: "medium",
          path,
          added,
          removed,
          evidence: [path],
        });
      }
    }
    if (file.role === "snapshot") {
      const lost = file.lines.filter((line) => signOf(file, line) === "-").length;
      if (lost > 0) {
        snapshotLines += lost;
        snapshotPaths.push(path);
      }
    }
  });
  if (snapshotLines >= SNAPSHOT_THRESHOLD) {
    risks.push({
      kind: "snapshot-bulk-update",
      severity: "medium",
      removedLines: snapshotLines,
      evidence: snapshotPaths.sort(compareUtf16),
    });
  }
  return risks.sort(
    (a, b) => compareUtf16(a.kind, b.kind) || compareUtf16(a.path ?? "", b.path ?? ""),
  );
}

// ---------------------------------------------------------------------------------------------
// The driver and the checks.
// ---------------------------------------------------------------------------------------------

function toObserved(risks: ReadonlyArray<FactRiskSignal>): Array<ExpectedRisk> {
  return risks
    .filter((risk) => VERIFICATION_KINDS.has(risk.kind))
    .map(({ constraint: _area, hardToReverse: _hard, evidence, ...values }) => ({
      ...values,
      evidence: evidence.map((ref) => ref.path),
    }));
}

// The driver runs the files in order and reversed, and records the verification-change signals of
// each run; other kinds belong to the other analyze oracles.
function drive(plan: Plan, observe: (checkpoint: string, value: unknown) => void): void {
  const indexed = plan.files.map((file, index) => ({ file, index }));
  try {
    observe("risks", toObserved(analyzePr(toPr(indexed)).risks));
    observe("reversed", toObserved(analyzePr(toPr([...indexed].reverse())).risks));
  } catch (error) {
    observe("threw", error instanceof Error ? `${error.name}: ${error.message}` : String(error));
  }
}

function getRisks(
  observations: ReadonlyArray<Observation>,
  checkpoint: string,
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
  const found = observations.find((obs) => obs.checkpoint === checkpoint);
  if (found === undefined) {
    return {
      ok: false,
      result: violation(checkpoint, `driver recorded no ${checkpoint} observation`, law, {
        actual: undefined,
        expected: `a ${checkpoint} observation`,
      }),
    };
  }
  return { ok: true, value: found.value as Array<ExpectedRisk> };
}

function checkKinds(
  kinds: ReadonlyArray<string>,
  law: string,
  observations: ReadonlyArray<Observation>,
  expected: ReadonlyArray<ExpectedRisk>,
) {
  const risks = getRisks(observations, "risks", law);
  if (!risks.ok) return risks.result;
  const keep = (risk: ExpectedRisk) => kinds.includes(risk.kind);
  return (
    differs(
      "risks",
      law,
      risks.value.filter(keep),
      expected.filter(keep),
      `${kinds.join("/")} signals differed from the model`,
    ) ?? pass
  );
}

// ---------------------------------------------------------------------------------------------
// Constructions: each state's history keeps its own files first and fills the remaining slots with
// the generated history's files when the state still holds; otherwise the construction alone.
// ---------------------------------------------------------------------------------------------

const ln = (sign: Sign, kind: LineKind, variant = 0, indent = false): LinePlan => ({
  sign,
  kind,
  variant,
  indent,
});
const file = (
  role: Role,
  lines: Array<LinePlan>,
  status: Status = "modified",
  shape = 0,
  form: Form = "plain",
): FilePlan => ({ role, shape, status, form, lines });
// The look-alikes outnumber one file's lines, so a construction spreads them over two files.
const HALF = Math.ceil(CATALOG.neutral.length / 2);
const repeat = (count: number, line: LinePlan): Array<LinePlan> =>
  Array.from({ length: count }, (_, i) => ({
    ...line,
    variant: (line.variant + i) % CATALOG[line.kind].length,
  }));

interface Construction {
  state: string;
  plan: Plan;
  holds: (plan: Plan) => boolean;
}

const firesOn = (kind: string) => (plan: Plan) =>
  expectedRisks(plan).some((risk) => risk.kind === kind);
const silentOn = (kind: string) => (plan: Plan) => !firesOn(kind)(plan);

function constructed(list: ReadonlyArray<Construction>) {
  return list.map(({ state, plan, holds }) => ({
    name: state,
    enters: [state],
    build: (base: Plan): Plan => {
      // Base files go after the construction's, so their paths take later indices.
      const merged: Plan = { files: [...plan.files, ...base.files].slice(0, MAX_FILES) };
      return holds(merged) && expectedOfFirst(merged, plan) ? merged : plan;
    },
  }));
}

// A merged history keeps the construction's own signals: base files may add signals of their own,
// but must not change what the constructed files show.
function expectedOfFirst(merged: Plan, plan: Plan): boolean {
  const own = new Set(plan.files.map((f, index) => pathOf(f, index)));
  const pick = (risks: Array<ExpectedRisk>) =>
    JSON.stringify(
      risks.filter(
        (risk) => risk.kind !== "snapshot-bulk-update" && risk.evidence.every((p) => own.has(p)),
      ),
    );
  return (
    pick(expectedRisks(merged)) === pick(expectedRisks(plan)) &&
    !merged.files.slice(plan.files.length).some((f) => f.role === "snapshot")
  );
}

function reachedFrom(list: ReadonlyArray<Construction>) {
  return (plan: Plan): Array<string> =>
    list.filter(({ state, plan: own }) => matches(plan, own, state, list)).map((c) => c.state);
}

// A history enters a state when its first files are the construction's and the state holds.
function matches(plan: Plan, own: Plan, state: string, list: ReadonlyArray<Construction>): boolean {
  const construction = list.find((c) => c.state === state);
  return (
    construction !== undefined &&
    JSON.stringify(plan.files.slice(0, own.files.length)) === JSON.stringify(own.files) &&
    construction.holds(plan)
  );
}

// ---------------------------------------------------------------------------------------------
// Law: test-disabled fires on a net increase of disabling markers in a test that remains.
// ---------------------------------------------------------------------------------------------

const DISABLED_CASES: ReadonlyArray<Construction> = [
  ...CATALOG.disable.map((_, variant) => ({
    state: `disabling marker ${variant} fires`,
    plan: { files: [file("test", [ln("-", "neutral", 1), ln("+", "disable", variant)])] },
    holds: firesOn("test-disabled"),
  })),
  {
    state: "indented marker in python test fires",
    plan: { files: [file("test", [ln("+", "disable", 8, true)], "modified", 1)] },
    holds: firesOn("test-disabled"),
  },
  {
    state: "marker in new test file fires",
    plan: { files: [file("test", [ln("+", "disable", 0), ln("+", "neutral", 0)], "added", 2)] },
    holds: firesOn("test-disabled"),
  },
  {
    state: "marker with file headers fires",
    plan: { files: [file("test", [ln("+", "disable", 5)], "modified", 0, "headers")] },
    holds: firesOn("test-disabled"),
  },
  {
    state: "marker without patch silent",
    plan: { files: [file("test", [ln("+", "disable", 0)], "modified", 0, "omitted")] },
    holds: silentOn("test-disabled"),
  },
  {
    state: "moved marker silent",
    plan: { files: [file("test", [ln("-", "disable", 0), ln("+", "disable", 0, true)])] },
    holds: silentOn("test-disabled"),
  },
  {
    state: "one of two markers removed silent",
    plan: {
      files: [file("test", [ln("-", "disable", 0), ln("-", "disable", 1), ln("+", "disable", 2)])],
    },
    holds: silentOn("test-disabled"),
  },
  {
    state: "marker in context silent",
    plan: { files: [file("test", [ln(" ", "disable", 0), ln("+", "neutral", 0)])] },
    holds: silentOn("test-disabled"),
  },
  {
    state: "marker in production code silent",
    plan: { files: [file("code", [ln("+", "disable", 0)])] },
    holds: silentOn("test-disabled"),
  },
  {
    state: "marker in noise test silent",
    plan: { files: [file("noise-test", [ln("+", "disable", 0)])] },
    holds: silentOn("test-disabled"),
  },
  {
    state: "look-alikes in test silent",
    plan: {
      files: [
        file("test", repeat(HALF, ln("+", "neutral", 0))),
        file("test", repeat(HALF, ln("+", "neutral", HALF)), "modified", 1),
      ],
    },
    holds: silentOn("test-disabled"),
  },
];

oracleProperty({
  id: "test-disabled-on-net-increase",
  owns: ["src/core/analyze/verification-changes.ts"],
  law: {
    statement:
      "For every PR, test-disabled (high) fires for an included test-code file that remains at head iff its added lines hold more disabling markers than its removed lines, with the added and removed counts as numbers.",
    authority: AUTHORITY_DISABLED,
    limits: LIMITS,
  },
  histories: {
    arbitrary: planArb,
    runs: 100,
    fixedSeeds: [46],
    states: DISABLED_CASES.map((c) => c.state),
    constructed: constructed(DISABLED_CASES),
  },
  model: expectedRisks,
  reached: reachedFrom(DISABLED_CASES),
  driver: drive,
  check: (_plan, observations, expected) =>
    checkKinds(["test-disabled"], "test-disabled-on-net-increase", observations, expected),
  calibrations: [
    {
      name: "rejects a silent skip",
      law: "test-disabled-on-net-increase",
      history: { constructed: "disabling marker 0 fires" },
      driver: (_plan, observe) => {
        observe("risks", []);
        observe("reversed", []);
      },
    },
  ],
});

// ---------------------------------------------------------------------------------------------
// Law: fewer assertions is assertion-removed; a rewritten one is expectation-changed.
// ---------------------------------------------------------------------------------------------

const ASSERTION_CASES: ReadonlyArray<Construction> = [
  ...CATALOG.assert.map((_, variant) => ({
    state: `assertion ${variant} removed fires`,
    plan: { files: [file("test", [ln("-", "assert", variant), ln("+", "neutral", 0)])] },
    holds: firesOn("assertion-removed"),
  })),
  {
    state: "rewritten expectation changed",
    plan: { files: [file("test", [ln("-", "assert", 0), ln("+", "assert", 1)])] },
    holds: firesOn("expectation-changed"),
  },
  {
    state: "rewritten among added changed",
    plan: {
      files: [
        file(
          "test",
          [ln("-", "assert", 2), ln("+", "assert", 3), ln("+", "assert", 4)],
          "modified",
          1,
        ),
      ],
    },
    holds: firesOn("expectation-changed"),
  },
  {
    state: "more removed than added removed",
    plan: {
      files: [file("test", [ln("-", "assert", 0), ln("-", "assert", 6), ln("+", "assert", 1)])],
    },
    holds: firesOn("assertion-removed"),
  },
  {
    state: "reindented assertion silent",
    plan: { files: [file("test", [ln("-", "assert", 0), ln("+", "assert", 0, true)])] },
    holds: (plan) => silentOn("assertion-removed")(plan) && silentOn("expectation-changed")(plan),
  },
  {
    state: "swapped assertions silent",
    plan: {
      files: [
        file(
          "test",
          [ln("-", "assert", 8), ln("-", "assert", 9), ln("+", "assert", 9), ln("+", "assert", 8)],
          "modified",
          2,
        ),
      ],
    },
    holds: (plan) => silentOn("assertion-removed")(plan) && silentOn("expectation-changed")(plan),
  },
  {
    state: "added assertion silent",
    plan: { files: [file("test", [ln("+", "assert", 0)])] },
    holds: (plan) => silentOn("assertion-removed")(plan) && silentOn("expectation-changed")(plan),
  },
  {
    state: "deleted test silent",
    plan: { files: [file("test", [ln("-", "assert", 0), ln("-", "disable", 0)], "deleted")] },
    holds: (plan) => silentOn("assertion-removed")(plan) && silentOn("test-disabled")(plan),
  },
  {
    state: "assertion in production code silent",
    plan: { files: [file("code", [ln("-", "assert", 0)])] },
    holds: silentOn("assertion-removed"),
  },
  {
    state: "assertion in noise test silent",
    plan: { files: [file("noise-test", [ln("-", "assert", 0)])] },
    holds: silentOn("assertion-removed"),
  },
  {
    state: "look-alikes removed silent",
    plan: {
      files: [
        file("test", repeat(HALF, ln("-", "neutral", 0))),
        file("test", repeat(HALF, ln("-", "neutral", HALF)), "modified", 1),
      ],
    },
    holds: (plan) => silentOn("assertion-removed")(plan) && silentOn("expectation-changed")(plan),
  },
  {
    state: "renamed test with removed assertion fires",
    plan: { files: [file("test", [ln("-", "assert", 10)], "renamed")] },
    holds: firesOn("assertion-removed"),
  },
];

oracleProperty({
  id: "assertions-removed-or-changed",
  owns: ["src/core/analyze/verification-changes.ts"],
  law: {
    statement:
      "For every included test-code file that remains at head, assertion-removed (medium) fires iff its removed lines hold more assertions than its added lines, and otherwise expectation-changed (low) fires iff some removed assertion, trimmed, has no equal among the added ones; both carry the added and removed counts as numbers.",
    authority: AUTHORITY_ASSERTIONS,
    limits: LIMITS,
  },
  histories: {
    arbitrary: planArb,
    runs: 100,
    fixedSeeds: [46],
    states: ASSERTION_CASES.map((c) => c.state),
    constructed: constructed(ASSERTION_CASES),
  },
  model: expectedRisks,
  reached: reachedFrom(ASSERTION_CASES),
  driver: drive,
  check: (_plan, observations, expected) =>
    checkKinds(
      ["assertion-removed", "expectation-changed"],
      "assertions-removed-or-changed",
      observations,
      expected,
    ),
  calibrations: [
    {
      name: "rejects calling a rewrite a removal",
      law: "assertions-removed-or-changed",
      history: { constructed: "rewritten expectation changed" },
      driver: (plan, observe) => {
        const path = pathOf(plan.files[0] as FilePlan, 0);
        const wrong = [
          {
            kind: "assertion-removed",
            severity: "medium",
            path,
            added: 1,
            removed: 1,
            evidence: [path],
          },
        ];
        observe("risks", wrong);
        observe("reversed", wrong);
      },
    },
  ],
});

// ---------------------------------------------------------------------------------------------
// Law: snapshot paths losing 20 lines in all is a bulk update.
// ---------------------------------------------------------------------------------------------

const SNAPSHOT_CASES: ReadonlyArray<Construction> = [
  {
    state: "snapshot at 20 fires",
    plan: { files: [file("snapshot", repeat(20, ln("-", "neutral", 0)))] },
    holds: firesOn("snapshot-bulk-update"),
  },
  {
    state: "snapshot at 19 silent",
    plan: {
      files: [file("snapshot", [...repeat(19, ln("-", "neutral", 0)), ln("+", "neutral", 1)])],
    },
    holds: (plan) => silentOn("snapshot-bulk-update")(plan) && plan.files.length === 1,
  },
  {
    state: "snapshots split across shapes fire",
    plan: {
      files: [
        file("snapshot", repeat(10, ln("-", "neutral", 2)), "modified", 1),
        file(
          "snapshot",
          [...repeat(10, ln("-", "neutral", 3)), ln(" ", "neutral", 0)],
          "modified",
          2,
        ),
      ],
    },
    holds: firesOn("snapshot-bulk-update"),
  },
  {
    state: "snapshot without patch at 20 fires",
    plan: {
      files: [file("snapshot", repeat(20, ln("-", "neutral", 0)), "modified", 1, "omitted")],
    },
    holds: firesOn("snapshot-bulk-update"),
  },
  {
    state: "file headers not counted",
    plan: {
      files: [file("snapshot", repeat(19, ln("-", "neutral", 0)), "modified", 0, "headers")],
    },
    holds: (plan) => silentOn("snapshot-bulk-update")(plan) && plan.files.length === 1,
  },
  {
    state: "header-like lines inside a hunk count",
    plan: {
      files: [
        file(
          "snapshot",
          Array.from({ length: 20 }, () =>
            ln("-", "neutral", CATALOG.neutral.indexOf("-- keeps order")),
          ),
          "modified",
          2,
          "headers",
        ),
      ],
    },
    holds: firesOn("snapshot-bulk-update"),
  },
  {
    state: "snapshot that only gains silent",
    plan: { files: [file("snapshot", repeat(24, ln("+", "neutral", 0)))] },
    holds: (plan) => silentOn("snapshot-bulk-update")(plan) && plan.files.length === 1,
  },
  {
    state: "deleted snapshot counts",
    plan: { files: [file("snapshot", repeat(21, ln(" ", "neutral", 0)), "deleted")] },
    holds: firesOn("snapshot-bulk-update"),
  },
  {
    state: "other noise losing lines silent",
    plan: {
      files: [
        file("noise-code", repeat(HALF, ln("-", "neutral", 0))),
        file("noise-test", repeat(HALF, ln("-", "neutral", HALF))),
      ],
    },
    holds: (plan) => silentOn("snapshot-bulk-update")(plan) && plan.files.length === 2,
  },
  {
    state: "unchanged snapshot cited only when it lost lines",
    plan: {
      files: [
        file("snapshot", repeat(20, ln("-", "neutral", 0))),
        file("snapshot", repeat(3, ln("+", "neutral", 0)), "modified", 1),
      ],
    },
    holds: firesOn("snapshot-bulk-update"),
  },
];

oracleProperty({
  id: "snapshot-bulk-update-at-20",
  owns: ["src/core/analyze/verification-changes.ts"],
  law: {
    statement:
      "For every PR, snapshot-bulk-update (medium) fires once iff the snapshot paths (*.snap and __snapshots__/, noise or not) lose at least 20 lines in all, and it cites each snapshot path that lost a line, in UTF-16 order.",
    authority: AUTHORITY_SNAPSHOTS,
    limits: LIMITS,
  },
  histories: {
    arbitrary: planArb,
    runs: 100,
    fixedSeeds: [46],
    states: SNAPSHOT_CASES.map((c) => c.state),
    constructed: constructed(SNAPSHOT_CASES),
  },
  model: expectedRisks,
  reached: reachedFrom(SNAPSHOT_CASES),
  driver: drive,
  check: (_plan, observations, expected) =>
    checkKinds(["snapshot-bulk-update"], "snapshot-bulk-update-at-20", observations, expected),
  calibrations: [
    {
      name: "rejects firing at 19 lines",
      law: "snapshot-bulk-update-at-20",
      history: { constructed: "snapshot at 19 silent" },
      driver: (plan, observe) => {
        const wrong = [
          {
            kind: "snapshot-bulk-update",
            severity: "medium",
            removedLines: 19,
            evidence: [pathOf(plan.files[0] as FilePlan, 0)],
          },
        ];
        observe("risks", wrong);
        observe("reversed", wrong);
      },
    },
  ],
});

// ---------------------------------------------------------------------------------------------
// Law: check-suppressed fires on a net increase of suppressions in a non-doc included file.
// ---------------------------------------------------------------------------------------------

const SUPPRESSED_CASES: ReadonlyArray<Construction> = [
  ...CATALOG.suppress.map((_, variant) => ({
    state: `suppression ${variant} fires`,
    plan: {
      files: [
        file(
          "code",
          [ln("-", "neutral", 0), ln("+", "suppress", variant)],
          "modified",
          variant % 3,
        ),
      ],
    },
    holds: firesOn("check-suppressed"),
  })),
  {
    state: "suppression in test fires",
    plan: { files: [file("test", [ln("+", "suppress", 0, true)])] },
    holds: firesOn("check-suppressed"),
  },
  {
    state: "moved suppression silent",
    plan: { files: [file("code", [ln("-", "suppress", 3), ln("+", "suppress", 3, true)])] },
    holds: silentOn("check-suppressed"),
  },
  {
    state: "swapped suppression kinds silent",
    plan: { files: [file("code", [ln("-", "suppress", 0), ln("+", "suppress", 1)])] },
    holds: silentOn("check-suppressed"),
  },
  {
    state: "suppression in doc silent",
    plan: { files: [file("doc", [ln("+", "suppress", 4)])] },
    holds: silentOn("check-suppressed"),
  },
  {
    state: "suppression in noise silent",
    plan: {
      files: [
        file("noise-code", [ln("+", "suppress", 0)]),
        file("snapshot", [ln("+", "suppress", 0)]),
      ],
    },
    holds: (plan) => silentOn("check-suppressed")(plan) && plan.files.length === 2,
  },
  {
    state: "suppression in context silent",
    plan: { files: [file("code", [ln(" ", "suppress", 0), ln("+", "neutral", 0)])] },
    holds: silentOn("check-suppressed"),
  },
  {
    state: "look-alikes in code silent",
    plan: {
      files: [
        file("code", repeat(HALF, ln("+", "neutral", 0))),
        file("code", repeat(HALF, ln("+", "neutral", HALF)), "modified", 1),
      ],
    },
    holds: silentOn("check-suppressed"),
  },
];

oracleProperty({
  id: "check-suppressed-on-net-increase",
  owns: ["src/core/analyze/verification-changes.ts"],
  law: {
    statement:
      "For every PR, check-suppressed (medium) fires for an included file that is not a doc, production code and tests alike, iff its added lines hold more suppression comments than its removed lines, with the added and removed counts as numbers.",
    authority: AUTHORITY_SUPPRESSED,
    limits: LIMITS,
  },
  histories: {
    arbitrary: planArb,
    runs: 100,
    fixedSeeds: [46],
    states: SUPPRESSED_CASES.map((c) => c.state),
    constructed: constructed(SUPPRESSED_CASES),
  },
  model: expectedRisks,
  reached: reachedFrom(SUPPRESSED_CASES),
  driver: drive,
  check: (_plan, observations, expected) =>
    checkKinds(["check-suppressed"], "check-suppressed-on-net-increase", observations, expected),
  calibrations: [
    {
      name: "rejects flagging a doc",
      law: "check-suppressed-on-net-increase",
      history: { constructed: "suppression in doc silent" },
      driver: (plan, observe) => {
        const path = pathOf(plan.files[0] as FilePlan, 0);
        const wrong = [
          {
            kind: "check-suppressed",
            severity: "medium",
            path,
            added: 1,
            removed: 0,
            evidence: [path],
          },
        ];
        observe("risks", wrong);
        observe("reversed", wrong);
      },
    },
  ],
});

// ---------------------------------------------------------------------------------------------
// Law: the order of pr.files does not change the signals.
// ---------------------------------------------------------------------------------------------

const ORDER_CASES: ReadonlyArray<Construction> = [
  {
    state: "several signals in reverse",
    plan: {
      files: [
        file("snapshot", repeat(HALF, ln("-", "neutral", 0)), "modified", 1),
        file("test", [ln("+", "disable", 0), ln("-", "assert", 0), ln("+", "suppress", 0)]),
        file("snapshot", repeat(HALF, ln("-", "neutral", 0))),
        file("code", [ln("+", "suppress", 1)], "modified", 2),
      ],
    },
    holds: (plan) => expectedRisks(plan).length >= 4,
  },
];

oracleProperty({
  id: "verification-changes-order-independent",
  owns: ["src/core/analyze/verification-changes.ts"],
  law: {
    statement:
      "For every PR, analyzePr returns the same verification-change signals, in UTF-16 order of kind, then of path, whatever the order of pr.files.",
    authority: AUTHORITY_ORDER,
    limits: LIMITS,
  },
  histories: {
    arbitrary: planArb,
    runs: 100,
    fixedSeeds: [46],
    states: ORDER_CASES.map((c) => c.state),
    constructed: constructed(ORDER_CASES),
  },
  model: expectedRisks,
  reached: reachedFrom(ORDER_CASES),
  driver: drive,
  check: (_plan, observations, expected) => {
    const law = "verification-changes-order-independent";
    const reversed = getRisks(observations, "reversed", law);
    if (!reversed.ok) return reversed.result;
    return (
      differs("reversed", law, reversed.value, expected, "reversed files changed the signals") ??
      pass
    );
  },
  calibrations: [
    {
      name: "rejects evidence in input order",
      law: "verification-changes-order-independent",
      history: { constructed: "several signals in reverse" },
      driver: (plan, observe) => {
        const expected = expectedRisks(plan);
        observe("risks", expected);
        observe(
          "reversed",
          expected.map((risk) => ({ ...risk, evidence: [...risk.evidence].reverse() })),
        );
      },
    },
  ],
});
