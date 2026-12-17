import type { PrFile } from "../schemas/index.js";
import type { RiskDraft } from "./constraint-signals.js";
import { isDocPath, isSnapshotPath, isTestCodePath } from "./file-roles.js";

interface ClassifiedPrFile {
  file: PrFile;
  exclusionReason: string | undefined;
}

export const SNAPSHOT_BULK_UPDATE_LINES = 20;

// Jasmine-style `fit(` and `xit(` are free functions; `model.fit(` is a method call.
const DISABLING_MARKER =
  /\b(?:it|test|describe|suite|bench)\.(?:skip|only|fails|todo)\b|(?<![.\w])(?:xit|xtest|xdescribe|fit|fdescribe)\s*\(|@pytest\.mark\.(?:skip|skipif|xfail)\b|@unittest\.skip|\.skipTest\s*\(|\bt\.Skip(?:f|Now)?\s*\(|#\[ignore\b|@(?:Disabled|Ignore)\b/;
// `assert` alone, called, through a method (`assert.strictEqual(`), or as a prefix of a CamelCase
// or snake-case assertion such as `assertEquals(` and `assert_eq!(`; `assertion_count` is a name.
// Declaring `assert` (`import assert from`, `assert := assert.New(t)`) checks nothing, and testify's
// `require.Equal(` is CamelCase where Node's `require.resolve(` is not.
const ASSERTION =
  /\bexpect\s*\(|\bassert(?:\s(?!\s*(?:[=:}]|(?:from|as)\b|$))|\(|!\s*\(|\.(?!New\b)\w+\s*\(|[A-Z_]\w*!?\s*\()|\bt\.(?:Errorf?|Fatalf?|Fail(?:Now)?)\s*\(|\brequire\.(?!New\b)[A-Z]\w*\s*\(|\bXCTAssert\w*\s*\(|\.should\b/;
// A directive takes effect only at the start of a comment; anywhere later in one, it is prose.
const SUPPRESSION_DIRECTIVE =
  /^(?:\/\/|\/\*|#)\s*(?:@ts-(?:ignore|expect-error|nocheck)\b|eslint-disable|biome-ignore\b|noqa\b|type:\s*ignore\b|pylint:\s*disable\b|nolint\b|(?:c8|istanbul)\s+ignore\b)/;
const SUPPRESSION_ATTRIBUTE = /#!?\[allow\(|@SuppressWarnings\b/;
// A `/` after one of these, or at the start, opens a regex literal; after a value it divides.
const BEFORE_REGEX = /(?:^|[(,=:[!&|?{;]|=>|\breturn)\s*$/;
const BLOCK_COMMENT_CONTINUATION = /^\s*\*/;
const HUNK_HEADER = /^@@ /;

interface LineParts {
  code: string;
  comments: Array<string>;
}

// One token per match: a quoted literal (to its close or the line's end), a line or block comment,
// a `/` or `#` whose meaning depends on what precedes it, or a run of other code.
// Quotes are escaped so that no tool reading this file takes them for the start of a string.
const TOKEN =
  /([\x22\x27\x60])(?:\\.|(?!\1)[^\\])*\1?|\/\/.*|\/\*.*?(?:\*\/|$)|\/|#|[^\x22\x27\x60/#]+/g;
const REGEX_LITERAL = /^\/(?:\\.|\[(?:\\.|[^\]\\])*\]?|[^/\\[])*\/?/;

// `#` opens a comment after whitespace (Python, shell), never in `this.#x` or Rust's `#[`.
function opensHashComment(line: string, at: number): boolean {
  return (at === 0 || /\s/.test(line[at - 1] as string)) && !/^#!?\[/.test(line.slice(at));
}

// A regex literal ends the tokens of a pass and the rest of the line is read anew, so no index is
// ever rewound; a loop, not recursion, so that a minified line cannot exhaust the stack.
function scan(line: string): LineParts {
  let code = "";
  const comments: Array<string> = [];
  let text: string | undefined = line;
  while (text !== undefined) {
    const rest: string = text;
    text = undefined;
    for (const match of rest.matchAll(TOKEN)) {
      const token = match[0];
      const at = match.index;
      if (token === "/" && BEFORE_REGEX.test(code)) {
        text = rest.slice(at).replace(REGEX_LITERAL, "");
        code += "//";
        break;
      }
      if (token === "#" && opensHashComment(rest, at)) {
        comments.push(rest.slice(at));
        break;
      }
      if (token.startsWith("//") || token.startsWith("/*")) {
        comments.push(token);
        code += " ";
      } else {
        code += match[1] === undefined ? token : match[1] + match[1];
      }
    }
  }
  return { code, comments };
}

/**
 * Splits one line into its code, with every literal emptied, and its comments, each from its
 * opener; a comment's own `//` or `#` opens nothing. Each line is read alone, so a literal or
 * block comment that spans lines is read as code past its first line.
 */
function partsOf(line: string): LineParts {
  return BLOCK_COMMENT_CONTINUATION.test(line) ? { code: "", comments: [line] } : scan(line);
}

interface Sides {
  added: Array<string>;
  removed: Array<string>;
}

// File headers (`---`, `+++`) come only before the first hunk; inside one, they are changed lines.
function sidesOf(patch: string | undefined): Sides {
  const sides: Sides = { added: [], removed: [] };
  let inHunk = false;
  for (const line of patch?.split(/\r?\n/) ?? []) {
    if (HUNK_HEADER.test(line)) {
      inHunk = true;
    } else if (inHunk && line.startsWith("+")) {
      sides.added.push(line.slice(1));
    } else if (inHunk && line.startsWith("-")) {
      sides.removed.push(line.slice(1));
    }
  }
  return sides;
}

const inCode = (pattern: RegExp) => (line: string) => pattern.test(partsOf(line).code);
const isDisabling = inCode(DISABLING_MARKER);
const isAssertion = inCode(ASSERTION);
function isSuppression(line: string): boolean {
  const { code, comments } = partsOf(line);
  return (
    comments.some((comment) => SUPPRESSION_DIRECTIVE.test(comment)) ||
    SUPPRESSION_ATTRIBUTE.test(code)
  );
}

const matching = (lines: ReadonlyArray<string>, holds: (line: string) => boolean): Array<string> =>
  lines.filter(holds).map((line) => line.trim());

function hasRewrittenAssertion(removed: ReadonlyArray<string>, added: ReadonlyArray<string>) {
  const left = new Map<string, number>();
  for (const line of added) left.set(line, (left.get(line) ?? 0) + 1);
  return removed.some((line) => {
    const count = left.get(line) ?? 0;
    left.set(line, count - 1);
    return count === 0;
  });
}

function detectFileChanges(file: PrFile, sides: Sides, risks: Array<RiskDraft>): void {
  const evidence = [{ path: file.path }];
  if (isTestCodePath(file.path) && file.status !== "deleted") {
    const disabledAdded = matching(sides.added, isDisabling).length;
    const disabledRemoved = matching(sides.removed, isDisabling).length;
    if (disabledAdded > disabledRemoved) {
      risks.push({
        kind: "test-disabled",
        severity: "high",
        title: `Test disabled in ${file.path}`,
        detail: `Disabling markers: +${disabledAdded} -${disabledRemoved}`,
        evidence,
      });
    }
    const added = matching(sides.added, isAssertion);
    const removed = matching(sides.removed, isAssertion);
    const detail = `Assertions: +${added.length} -${removed.length}`;
    if (removed.length > added.length) {
      risks.push({
        kind: "assertion-removed",
        severity: "medium",
        title: `Assertions removed in ${file.path}`,
        detail,
        evidence,
      });
    } else if (hasRewrittenAssertion(removed, added)) {
      risks.push({
        kind: "expectation-changed",
        severity: "low",
        title: `Expectations changed in ${file.path}`,
        detail,
        evidence,
      });
    }
  }
  if (!isDocPath(file.path)) {
    const added = matching(sides.added, isSuppression).length;
    const removed = matching(sides.removed, isSuppression).length;
    if (added > removed) {
      risks.push({
        kind: "check-suppressed",
        severity: "medium",
        title: `Checks suppressed in ${file.path}`,
        detail: `Suppressions: +${added} -${removed}`,
        evidence,
      });
    }
  }
}

/**
 * Signals where a PR weakens or rewrites its own verification. Disabling markers and suppressions
 * count on a net increase, assertions on a net decrease, so a moved line raises nothing.
 */
export function detectVerificationChanges(
  files: ReadonlyArray<ClassifiedPrFile>,
): Array<RiskDraft> {
  const risks: Array<RiskDraft> = [];
  const snapshotPaths: Array<string> = [];
  let snapshotLines = 0;
  for (const { file, exclusionReason } of files) {
    const sides = sidesOf(file.patch);
    if (exclusionReason === undefined) {
      detectFileChanges(file, sides, risks);
    }
    // GitHub omits the patch of a large diff but still counts its lines.
    const lost = file.patch === undefined ? file.deletions : sides.removed.length;
    if (isSnapshotPath(file.path) && lost > 0) {
      snapshotLines += lost;
      snapshotPaths.push(file.path);
    }
  }
  if (snapshotLines >= SNAPSHOT_BULK_UPDATE_LINES) {
    risks.push({
      kind: "snapshot-bulk-update",
      severity: "medium",
      title: `Snapshots updated in bulk (${snapshotLines} lines removed)`,
      evidence: snapshotPaths.sort().map((path) => ({ path })),
    });
  }
  return risks;
}
