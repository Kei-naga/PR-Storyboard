import { describe, expect, it } from "vitest";
import { detectVerificationChanges } from "./verification-changes.js";

// What one changed line in a test file counts as: a disabling marker, an assertion, or a
// suppression. Each is read through the signal its net change raises.
function kindsWhen(side: "added" | "removed", line: string): Array<string> {
  const sign = side === "added" ? "+" : "-";
  return detectVerificationChanges([
    {
      file: {
        path: "src/a.test.ts",
        status: "modified",
        additions: side === "added" ? 1 : 0,
        deletions: side === "removed" ? 1 : 0,
        patch: `@@ -1,1 +1,1 @@\n${sign}${line}`,
      },
      exclusionReason: undefined,
    },
  ]).map((risk) => risk.kind);
}

const isDisabling = (line: string) => kindsWhen("added", line).includes("test-disabled");
const isAssertion = (line: string) => kindsWhen("removed", line).includes("assertion-removed");
const isSuppression = (line: string) => kindsWhen("added", line).includes("check-suppressed");

describe("disabling markers", () => {
  it.each([
    'it.skip("a", run);',
    'test.only("a", run);',
    'describe.fails("a", run);',
    'suite.todo("a");',
    'bench.skip("a", run);',
    'xit("a", run);',
    'xtest("a", run);',
    'xdescribe("a", run);',
    'fit("a", run);',
    'fdescribe("a", run);',
    "@pytest.mark.skip",
    '@pytest.mark.skipif(sys.platform == "win32")',
    "@pytest.mark.xfail",
    '@unittest.skip("flaky")',
    'self.skipTest("flaky")',
    "t.Skip()",
    't.Skipf("flaky %d", n)',
    "t.SkipNow()",
    "#[ignore]",
    "@Disabled",
    "@Ignore",
    // A `>` that is not `=>` is no place for a regex literal, so the rest of the line is code.
    '<Select<Option> /> it.skip("a", run);',
    // Code after a closed block comment still counts.
    '/* note */ it.skip("a", run);',
    // An escaped backslash is one character, so the next quote closes the literal.
    'const s = "\\\\"; it.skip("a", run);',
  ])("counts %s", (line) => {
    expect(isDisabling(line)).toBe(true);
  });

  it.each([
    "model.fit(x, y);",
    "that.Skip();",
    // In a literal or a comment, a marker is text.
    'const s = "it.skip(";',
    'const s = "a\\" it.skip(";',
    'run(); // it.skip("a", run);',
    '/* it.skip("a", run); */ run();',
    'value /* it.skip("a", run);',
    'x = 1  # it.skip("a", run)',
    '   * it.skip("a", run);',
    // After an operator, a keyword, or at the start, `/` opens a regex literal.
    "/it.skip(/.test(s);",
    "f(/it.skip(/);",
    "f(a, /it.skip(/);",
    "x = /it.skip(/;",
    "const o = { k: /it.skip(/ };",
    "const a = [/it.skip(/];",
    "if (!/it.skip(/.test(s)) run();",
    "a && /it.skip(/.test(s);",
    "a || /it.skip(/.test(s);",
    "a ? /it.skip(/ : b;",
    "{ /it.skip(/.test(s); }",
    "run(); /it.skip(/.test(s);",
    "(s) => /it.skip(/.test(s);",
    "return /it.skip(/.test(s);",
    // A regex literal ends at its own unescaped `/`, outside a class.
    "x = /\\/it.skip(/;",
    "x = /[/]it.skip(/;",
    "x = /[\\]/]it.skip(/;",
    "x = /[/x]it.skip(/;",
  ])("does not count %s", (line) => {
    expect(isDisabling(line)).toBe(false);
  });
});

describe("assertions", () => {
  it.each([
    "expect(a).toBe(1);",
    "expect (a).toBe(1);",
    "assert x == 1",
    "assert(x);",
    "assert!(x);",
    "assert ! (x);",
    "assert.strictEqual(a, b);",
    "assertEquals(a, b);",
    "assert_eq!(a, b);",
    "assert from_cache()",
    "assert assessment_ok()",
    't.Error("bad")',
    't.Errorf("bad %d", n)',
    't.Fatal("bad")',
    't.Fatalf("bad %d", n)',
    "t.Fail()",
    "t.FailNow()",
    "require.Equal(t, a, b)",
    "XCTAssertEqual(a, b)",
    "x.should.equal(1);",
  ])("counts %s", (line) => {
    expect(isAssertion(line)).toBe(true);
  });

  it.each([
    'import assert from "node:assert";',
    "assert := assert.New(t)",
    "assert  = load()",
    "const o = { assert: true };",
    "const { assert } = lib;",
    "export { assert as check };",
    "x = assert ",
    "assertions_for(x);",
    "assertion_count = 1",
    'import { expect } from "vitest";',
    'require.resolve("x");',
    "r := require.New(t)",
  ])("does not count %s", (line) => {
    expect(isAssertion(line)).toBe(false);
  });
});

describe("suppressions", () => {
  it.each([
    "// @ts-ignore",
    "// @ts-expect-error",
    "// @ts-nocheck",
    "/* eslint-disable */",
    "// eslint-disable-next-line no-console",
    "// biome-ignore lint/style: reason",
    "x = 1  # noqa",
    "x = f()  # type: ignore",
    "# pylint: disable=unused-import",
    "//nolint",
    "/* c8 ignore next */",
    "/* istanbul ignore next */",
    "run(); // @ts-ignore",
    "#[allow(dead_code)]",
    "#![allow(unused)]",
    '@SuppressWarnings("unchecked")',
  ])("counts %s", (line) => {
    expect(isSuppression(line)).toBe(true);
  });

  it.each([
    "// see @ts-ignore in the docs",
    "// see // @ts-ignore below",
    "x = 1  # type: str",
    'const s = "// @ts-ignore";',
  ])("does not count %s", (line) => {
    expect(isSuppression(line)).toBe(false);
  });
});
