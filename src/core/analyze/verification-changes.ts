import type { FactRiskSignal, PrFile } from "../schemas/index.js";
import { isDocPath, isSnapshotPath, isTestCodePath } from "./file-roles.js";

export interface ClassifiedPrFile {
  file: PrFile;
  included: boolean;
}

export const SNAPSHOT_BULK_UPDATE_LINES = 20;

// Jasmine-style `fit(` and `xit(` are free functions; `model.fit(` is a method call.
const DISABLING_MARKER =
  /\b(?:it|test|describe|suite|bench)\.(?:skip|only|fails|todo)\b|(?<![.\w])(?:xit|xtest|xdescribe|fit|fdescribe)\s*\(|@pytest\.mark\.(?:skip|skipif|xfail)\b|@unittest\.skip|\.skipTest\s*\(|\bt\.Skip(?:f|Now)?\s*\(|#\[ignore\b|@(?:Disabled|Ignore)\b/;
// `assert` alone, called, through a method (`assert.strictEqual(`), or as a prefix of a CamelCase
// or snake-case assertion such as `assertEquals(` and `assert_eq!(`; `assertion_count` is a name.
const ASSERTION =
  /\bexpect\s*\(|\bassert(?:\s|\(|!\s*\(|\.\w+\s*\(|[A-Z_]\w*!?\s*\()|\bt\.(?:Errorf?|Fatalf?|Fail(?:Now)?)\s*\(|\brequire\.\w+\s*\(|\bXCTAssert\w*\s*\(|\.should\b/;
const SUPPRESSION =
  /@ts-(?:ignore|expect-error|nocheck)\b|\beslint-disable|\bbiome-ignore\b|#\s*noqa\b|#\s*type:\s*ignore\b|\bpylint:\s*disable\b|#!?\[allow\(|\/\/\s*nolint\b|@SuppressWarnings\b|\b(?:c8|istanbul)\s+ignore\b/;
const HUNK_HEADER = /^@@ /;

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

const matching = (lines: ReadonlyArray<string>, pattern: RegExp): Array<string> =>
  lines.filter((line) => pattern.test(line)).map((line) => line.trim());

function hasRewrittenAssertion(removed: ReadonlyArray<string>, added: ReadonlyArray<string>) {
  const left = new Map<string, number>();
  for (const line of added) left.set(line, (left.get(line) ?? 0) + 1);
  return removed.some((line) => {
    const count = left.get(line) ?? 0;
    left.set(line, count - 1);
    return count === 0;
  });
}

function detectFileChanges(file: PrFile, sides: Sides, risks: Array<FactRiskSignal>): void {
  const evidence = [{ path: file.path }];
  if (isTestCodePath(file.path) && file.status !== "deleted") {
    const disabledAdded = matching(sides.added, DISABLING_MARKER).length;
    const disabledRemoved = matching(sides.removed, DISABLING_MARKER).length;
    if (disabledAdded > disabledRemoved) {
      risks.push({
        kind: "test-disabled",
        severity: "high",
        title: `Test disabled in ${file.path}`,
        detail: `Disabling markers: +${disabledAdded} -${disabledRemoved}`,
        evidence,
      });
    }
    const added = matching(sides.added, ASSERTION);
    const removed = matching(sides.removed, ASSERTION);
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
    const added = matching(sides.added, SUPPRESSION).length;
    const removed = matching(sides.removed, SUPPRESSION).length;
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
): Array<FactRiskSignal> {
  const risks: Array<FactRiskSignal> = [];
  const snapshotPaths: Array<string> = [];
  let snapshotLines = 0;
  for (const { file, included } of files) {
    const sides = sidesOf(file.patch);
    if (included) {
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
