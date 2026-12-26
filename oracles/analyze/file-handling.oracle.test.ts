/**
 * This oracle owns how the `ignore` and `tests` lists of `.behavvy.yml` decide what the analysis
 * does with a file, checked on the `Facts` that `analyzePrDeep` returns. It owns `analyze-pr.ts`,
 * `verification-changes.ts`, `coverage.ts`, `public-api.ts`, `over-engineering.ts`, and
 * `module-dependencies.ts`, where each detector asks what a file is.
 *
 * ```ts
 * analyze({ ignore: ["examples/**", "!examples/api/**"] })
 * // → examples/login.ts is noise, exclusion { source: "config", pattern: "examples/**" }, no signal
 * // → examples/api/login.ts is included and raises auth-permission
 * analyze({ tests: ["qa/**"] }) // → qa/login.ts raises test signals and is a verification file
 * analyze({}) // → generated/, vendor/, dist/, and e2e/ hold ordinary code
 * ```
 *
 * Why does a file moved from `app/` to `examples/` stay in the analysis when `examples/` is
 * ignored? Production lost that file. Ignoring the move would hide a login that left the product.
 *
 * Each question has one ordered list of rules: the built-in ones, then `.gitattributes` (for noise
 * only), then the repository's own. The last rule that matches a file decides, and a `!` rule
 * decides that the file is ordinary. A noise file that the repository did not list still raises the
 * signals of its path and patch, since nobody chose to skip it.
 *
 * - `ignore-last-match-decides`: for every file, the last matching rule decides its exclusion.
 * - `ignored-files-raise-nothing`: for every file that `ignore` excludes, only a secret or a change
 *   to Behavvy's settings raises a signal.
 * - `ignore-covers-a-move-at-both-ends`: for every moved file, `ignore` needs both of its paths.
 * - `tests-last-match-decides`: for every file, the last matching rule decides whether it is a
 *   test, and every detector follows that one answer.
 *
 * All four rest on docs/adr/0045-ignore-and-tests-lists.md. A break shows up as a file excluded by
 * the wrong rule, or as a signal that is missing or that the file's role rules out.
 *
 * The model never sees a glob. A plan holds each rule as a structure (a directory, a directory name
 * at any depth, an extension, or a file name) and each file as a directory and a kind, so it
 * compares directories, and only the driver renders globs and paths. Each kind of file lists the
 * signals it raises and the role each one needs.
 *
 * Limits: up to four changed files from eighteen kinds in twelve directories, and up to four rules
 * per list; which built-in globs exist is `analyze-noise-classification-rules`'s and
 * `file-roles.test.ts`'s promise. An unchanged ignored file is not read, which `worktree.test.ts`
 * checks against git. `verificationFiles` does not look at `ignore`. A document or data file in a
 * `tests` glob is still no test code.
 */

import { differs, type Observation, oracleProperty, pass, violation } from "@tanstack/oracles";
import fc from "fast-check";
import {
  analyzePrDeep,
  createTreeSitterCodeParser,
  DEFAULT_STORYBOARD_CONFIG,
  type RepoAnalysisSnapshot,
} from "../../src/core/analyze/index.js";
import type { Facts, PrData, PrFile } from "../../src/core/schemas/index.js";

const parser = await createTreeSitterCodeParser();

const DECISION =
  "docs/adr/0045-ignore-and-tests-lists.md; issue #187; Decision by Kei-naga (GitHub Kei-naga), 2026-12-26";
const LIMITS =
  "Up to four changed files from eighteen kinds in twelve directories, and up to four rules per list.";
// ---------------------------------------------------------------------------------------------
// The grammar: changed files, by directory and kind, under two lists of rules.
// ---------------------------------------------------------------------------------------------

const DIRS = [
  "app",
  "app/api",
  "examples",
  "examples/api",
  "qa",
  "tests",
  "testdata",
  "fixtures",
  "app/generated",
  "vendor",
  "dist",
  "e2e",
] as const;
type Dir = (typeof DIRS)[number];

/**
 * What a signal needs of its file. `any` holds for every file, `unignored` for every file that
 * `ignore` does not exclude, and `plain` for an unignored file that is neither a test nor a doc.
 * The `included` ones also need the file not to be noise.
 */
type Needs = "any" | "unignored" | "plain" | "included" | "included-plain" | "included-test";

interface Kind {
  name: string;
  ext: string;
  status: "modified" | "deleted";
  additions: number;
  deletions: number;
  patch?: string;
  raises: ReadonlyArray<readonly [signal: string, needs: Needs]>;
  /** A document or a data file is never code nor test code. */
  form?: "doc" | "data";
  /** A language whose syntax, test markers, and assertions no definition covers. */
  unknownLanguage?: true;
}

const hunk = (...lines: Array<string>): string => `@@ -1,9 +1,9 @@\n${lines.join("\n")}\n`;
const FAKE_KEY = `AKIA${"A1".repeat(8)}`;

const KINDS = {
  login: {
    name: "login.ts",
    ext: "ts",
    status: "modified",
    additions: 3,
    deletions: 1,
    patch: hunk(
      "-  expect(total).toBe(1);",
      '+  it.skip("total", () => {});',
      "+  const url = process.env.URL;",
      "+  // eslint-disable-next-line no-console",
    ),
    raises: [
      ["auth-permission", "plain"],
      ["config-env", "plain"],
      ["check-suppressed", "included"],
      ["test-disabled", "included-test"],
      ["assertion-removed", "included-test"],
    ],
  },
  spec: {
    name: "total.test.ts",
    ext: "ts",
    status: "modified",
    additions: 1,
    deletions: 0,
    patch: hunk('+  it.skip("total", () => {});'),
    raises: [["test-disabled", "included-test"]],
  },
  guarded: {
    name: "guard.ts",
    ext: "ts",
    status: "modified",
    additions: 1,
    deletions: 0,
    raises: [["auth-permission", "unignored"]],
  },
  schema: {
    name: "api.graphql",
    ext: "graphql",
    status: "modified",
    additions: 1,
    deletions: 0,
    raises: [["schema-definition", "plain"]],
  },
  migration: {
    name: "0001.sql",
    ext: "sql",
    status: "modified",
    additions: 1,
    deletions: 0,
    raises: [["db-migration", "plain"]],
    unknownLanguage: true,
  },
  deploy: {
    name: "main.tf",
    ext: "tf",
    status: "modified",
    additions: 1,
    deletions: 0,
    raises: [],
  },
  manifest: {
    name: "package.json",
    ext: "json",
    status: "modified",
    additions: 1,
    deletions: 0,
    patch: hunk('   "dependencies": {', '+    "zod": "^4.0.0"', "   }"),
    raises: [["dependency-new", "unignored"]],
    form: "data",
  },
  dotenv: {
    name: ".env",
    ext: "env",
    status: "modified",
    additions: 1,
    deletions: 0,
    raises: [["config-env", "unignored"]],
    form: "data",
  },
  secret: {
    name: "key.ts",
    ext: "ts",
    status: "modified",
    additions: 1,
    deletions: 0,
    patch: hunk(`+const id = "${FAKE_KEY}";`),
    raises: [["secret-suspect", "any"]],
  },
  settings: {
    name: ".behavvy.yml",
    ext: "yml",
    status: "modified",
    additions: 1,
    deletions: 0,
    raises: [["config-env", "any"]],
    form: "data",
  },
  engine: {
    name: "engine.ts",
    ext: "ts",
    status: "deleted",
    additions: 0,
    deletions: 2,
    raises: [],
  },
  engineTest: {
    name: "engine.test.ts",
    ext: "ts",
    status: "deleted",
    additions: 0,
    deletions: 2,
    raises: [],
  },
  surface: {
    name: "index.ts",
    ext: "ts",
    status: "modified",
    additions: 3,
    deletions: 0,
    raises: [
      ["public-api", "included-plain"],
      ["over-engineering", "included-plain"],
      ["module-dependency-new", "included-plain"],
    ],
  },
  snapshot: {
    name: "view.snap",
    ext: "snap",
    status: "modified",
    additions: 0,
    deletions: 12,
    patch: hunk(...Array.from({ length: 12 }, (_, i) => `-  row ${i}`)),
    raises: [],
    unknownLanguage: true,
  },
  marked: {
    name: "client.ts",
    ext: "ts",
    status: "modified",
    additions: 1,
    deletions: 0,
    patch: hunk("+// @generated by a tool"),
    raises: [],
  },
  large: {
    name: "large.ts",
    ext: "ts",
    status: "modified",
    additions: 40,
    deletions: 10,
    raises: [],
  },
  doc: {
    name: "notes.md",
    ext: "md",
    status: "modified",
    additions: 1,
    deletions: 0,
    raises: [],
    form: "doc",
  },
  data: {
    name: "case.json",
    ext: "json",
    status: "modified",
    additions: 1,
    deletions: 0,
    raises: [],
    form: "data",
  },
} satisfies Record<string, Kind>;
type KindName = keyof typeof KINDS;
const KIND_NAMES = Object.keys(KINDS) as Array<KindName>;

const kindOf = (file: { kind: KindName }): Kind => KINDS[file.kind];

interface Place {
  dir: Dir;
  kind: KindName;
}

interface FilePlan extends Place {
  /** The directory the change moved the file from. */
  movedFrom: Dir | null;
}

type Target =
  | { by: "directory"; dir: Dir; slash: boolean }
  | { by: "directory-name"; name: string }
  | { by: "extension"; ext: string }
  | { by: "file-name"; kind: KindName };

interface Rule {
  negated: boolean;
  target: Target;
}

interface AttributeRule {
  target: Target;
  /** Whether the line sets `linguist-generated` or unsets it. */
  set: boolean;
}

interface Plan {
  files: Array<FilePlan>;
  /** Files at head that the change leaves alone. */
  unchanged: Array<Place>;
  attributes: Array<AttributeRule>;
  ignore: Array<Rule>;
  tests: Array<Rule>;
}

// Behavvy's settings live at the repository's root and nowhere else.
const directoryOf = ({ dir, kind }: Place): string => (kind === "settings" ? "" : dir);
const pathOf = (place: Place): string =>
  [directoryOf(place), kindOf(place).name].filter((part) => part !== "").join("/");
/** Where a moved file was; a deleted file or a move onto itself moved nowhere. */
const originOf = (file: FilePlan): Place | undefined =>
  file.movedFrom === null ||
  file.movedFrom === file.dir ||
  file.kind === "settings" ||
  kindOf(file).status === "deleted"
    ? undefined
    : { dir: file.movedFrom, kind: file.kind };

const dirArb = fc.constantFrom(...DIRS);
const kindArb = fc.constantFrom(...KIND_NAMES);
const fileArb: fc.Arbitrary<FilePlan> = fc.record({
  dir: dirArb,
  kind: kindArb,
  movedFrom: fc.constant(null),
});
const movedFileArb: fc.Arbitrary<FilePlan> = fc.record({
  dir: dirArb,
  kind: kindArb,
  movedFrom: fc.option(dirArb, { freq: 3 }),
});
const targetArb: fc.Arbitrary<Target> = fc.oneof(
  {
    weight: 4,
    arbitrary: fc.record({
      by: fc.constant("directory" as const),
      dir: dirArb,
      slash: fc.boolean(),
    }),
  },
  fc.record({
    by: fc.constant("directory-name" as const),
    name: fc.constantFrom("api", "generated", "tests"),
  }),
  fc.record({ by: fc.constant("extension" as const), ext: fc.constantFrom("ts", "sql", "snap") }),
  fc.record({ by: fc.constant("file-name" as const), kind: kindArb }),
);
const rulesArb = fc.array(fc.record({ negated: fc.boolean(), target: targetArb }), {
  maxLength: 4,
});
const attributesArb = fc.array(fc.record({ target: targetArb, set: fc.boolean() }), {
  maxLength: 2,
});

function plans(parts: {
  file?: fc.Arbitrary<FilePlan>;
  attributes?: fc.Arbitrary<Array<AttributeRule>>;
  ignore?: fc.Arbitrary<Array<Rule>>;
  tests?: fc.Arbitrary<Array<Rule>>;
}): fc.Arbitrary<Plan> {
  // `fc.constant([])` cannot take back a constructed empty list, which then could not shrink.
  const none = fc.array(fc.constant(null as never), { maxLength: 0 });
  return fc.record({
    files: fc.uniqueArray(parts.file ?? fileArb, {
      minLength: 1,
      maxLength: 4,
      selector: pathOf,
    }),
    unchanged: fc.uniqueArray(fc.record({ dir: dirArb, kind: kindArb }), {
      maxLength: 2,
      selector: pathOf,
    }),
    attributes: parts.attributes ?? none,
    ignore: parts.ignore ?? none,
    tests: parts.tests ?? none,
  });
}

// ---------------------------------------------------------------------------------------------
// The model: the last rule that matches decides, and each signal needs a role.
// ---------------------------------------------------------------------------------------------

interface Expected {
  files: Array<{ path: string; exclusion: [source: string, pattern: string | null] | null }>;
  signals: Array<string>;
  /** Changed files whose export changes the facts carry. */
  exports: Array<string>;
  unjudged: Array<string>;
  verificationFiles: Array<string>;
}

function matches(target: Target, place: Place): boolean {
  const segments = directoryOf(place).split("/");
  switch (target.by) {
    case "directory":
      return target.dir.split("/").every((segment, i) => segments[i] === segment);
    case "directory-name":
      return segments.includes(target.name);
    case "extension":
      return kindOf(place).ext === target.ext;
    case "file-name":
      return place.kind === target.kind;
  }
}

/** The text of a rule's glob, as the repository writes it. */
function globOf(target: Target): string {
  switch (target.by) {
    case "directory":
      return `${target.dir}/${target.slash ? "" : "**"}`;
    case "directory-name":
      return `**/${target.name}/**`;
    case "extension":
      return `*.${target.ext}`;
    case "file-name":
      return KINDS[target.kind].name;
  }
}

const lastMatch = <R extends { target: Target }>(
  rules: ReadonlyArray<R>,
  place: Place,
): R | undefined => rules.filter((rule) => matches(rule.target, place)).at(-1);

const isIn = (place: Place, name: string): boolean => directoryOf(place).split("/").includes(name);

type Exclusion = [source: "built-in" | "gitattributes" | "config", pattern: string | null] | null;

function exclusionOf(plan: Plan, file: FilePlan): Exclusion {
  const rule = lastMatch(plan.ignore, file);
  if (rule?.negated === true) return null;
  const origin = originOf(file);
  if (
    rule !== undefined &&
    (origin === undefined || lastMatch(plan.ignore, origin)?.negated === false)
  ) {
    return ["config", globOf(rule.target)];
  }
  const attribute = lastMatch(plan.attributes, file);
  if (attribute?.set === true) return ["gitattributes", attributeGlobOf(attribute.target)];
  if (isIn(file, "fixtures")) return ["built-in", "**/fixtures/**"];
  if (file.kind === "snapshot") return ["built-in", "*.snap"];
  return file.kind === "marked" ? ["built-in", null] : null;
}

interface Role {
  test: boolean;
  /** Holds test code, so it can disable a test or accompany a change. */
  testCode: boolean;
  code: boolean;
  /** A test input under `testdata/`. */
  input: boolean;
  /** Can be cited as evidence that a behavior is verified. */
  verification: boolean;
}

function roleOf(plan: Plan, place: Place): Role {
  const rule = lastMatch(plan.tests, place);
  const declared = rule === undefined ? undefined : !rule.negated;
  const testName = place.kind === "spec" || place.kind === "engineTest";
  const test = declared ?? (testName || isIn(place, "tests") || isIn(place, "testdata"));
  const input = declared !== false && isIn(place, "testdata");
  const { form } = kindOf(place);
  return {
    test,
    input,
    testCode: test && !input && form === undefined,
    code: !test && form === undefined,
    verification:
      (declared ?? testName) && !input && form === undefined && place.kind !== "snapshot",
  };
}

const TEST_INSUFFICIENT_LINES = 50;
const SNAPSHOT_BULK_LINES = 20;

function model(plan: Plan): Expected {
  const files = plan.files.map((file) => {
    const exclusion = exclusionOf(plan, file);
    return {
      path: pathOf(file),
      kind: file.kind,
      ...kindOf(file),
      role: roleOf(plan, file),
      exclusion,
      included: exclusion === null,
      ignored: exclusion?.[0] === "config",
    };
  });
  type Judged = (typeof files)[number];
  const isPlain = ({ role, form }: Judged): boolean => !role.test && form !== "doc";
  const holds: Record<Needs, (file: Judged) => boolean> = {
    any: () => true,
    unignored: (file) => !file.ignored,
    plain: (file) => !file.ignored && isPlain(file),
    included: (file) => file.included,
    "included-plain": (file) => file.included && isPlain(file),
    "included-test": (file) => file.included && file.role.testCode,
  };

  const signals = files.flatMap((file) =>
    file.raises
      .filter(([, needs]) => holds[needs](file))
      .map(([signal]) => `${signal}: ${file.path}`),
  );
  const cite = (signal: string, cited: ReadonlyArray<Judged>): void => {
    signals.push(
      `${signal}: ${cited
        .map((file) => file.path)
        .sort()
        .join(", ")}`,
    );
  };

  const deployed = files.filter((file) => file.kind === "deploy" && holds.plain(file));
  if (deployed.length > 0) cite("ci-deploy", deployed);

  const included = files.filter((file) => file.included);
  const code = included.filter((file) => file.role.code);
  const codeLines = code.reduce((sum, file) => sum + file.additions + file.deletions, 0);
  if (codeLines >= TEST_INSUFFICIENT_LINES && !included.some((file) => file.role.testCode)) {
    cite("test-insufficient", code);
  }

  const snapshots = files.filter((file) => file.kind === "snapshot" && !file.ignored);
  if (snapshots.reduce((sum, file) => sum + file.deletions, 0) >= SNAPSHOT_BULK_LINES) {
    cite("snapshot-bulk-update", snapshots);
  }

  // Without its test role, `engine.test.ts` is about `engine.test`, not about `engine`.
  const deletedEngines = code
    .filter((file) => file.kind === "engine")
    .map((file) => file.path)
    .sort();
  for (const file of included) {
    if (file.status !== "deleted" || !file.role.testCode) continue;
    signals.push(
      deletedEngines.length === 0
        ? `test-deletion: ${file.path} high`
        : `test-deletion: ${file.path} low with ${deletedEngines.join(", ")}`,
    );
  }

  const unjudged = included
    .filter((file) => file.unknownLanguage === true && !file.role.input)
    .flatMap((file) =>
      ["syntax", ...(file.role.testCode ? ["disabling", "assertions"] : [])].map(
        (item) => `${item}: ${file.path}`,
      ),
    );

  const surviving = plan.files.filter((file) => kindOf(file).status !== "deleted");
  return {
    files: files.map(({ path, exclusion }) => ({ path, exclusion })),
    signals: signals.sort(),
    exports: files
      .filter((file) => file.kind === "surface" && holds["included-plain"](file))
      .map((file) => file.path),
    unjudged: unjudged.sort(),
    verificationFiles: [
      ...new Set(
        [...surviving, ...unchangedOf(plan)]
          .filter((place) => roleOf(plan, place).verification)
          .map(pathOf),
      ),
    ].sort(),
  };
}

/** The unchanged files, without the paths the change touches. */
function unchangedOf(plan: Plan): Array<Place> {
  const changed = new Set(plan.files.map(pathOf));
  return plan.unchanged.filter((place) => !changed.has(pathOf(place)));
}

// ---------------------------------------------------------------------------------------------
// The driver: renders the pull request, the repository, and the lists.
// ---------------------------------------------------------------------------------------------

// `.gitattributes` has no `dir/` form.
function attributeGlobOf(target: Target): string {
  return globOf(target.by === "directory" ? { ...target, slash: false } : target);
}

function toPrFile(file: FilePlan): PrFile {
  const { status, additions, deletions, patch } = kindOf(file);
  const origin = originOf(file);
  return {
    path: pathOf(file),
    status: origin === undefined ? status : "renamed",
    ...(origin !== undefined ? { previousPath: pathOf(origin) } : {}),
    additions,
    deletions,
    ...(patch !== undefined ? { patch } : {}),
  };
}

function toPr(plan: Plan): PrData {
  return {
    schemaVersion: 3,
    repo: "example/pr-storyboard",
    pullRequest: { number: 187, title: "Touch files the repository lists", body: "" },
    baseSha: "1111111",
    headSha: "2222222",
    commits: [{ sha: "2222222", message: "Touch files" }],
    files: plan.files.map(toPrFile),
    headFiles: unchangedOf(plan).map(pathOf),
  };
}

const LIBRARY = { path: "lib/port.ts", content: "export const port = 1;\n" };
const SURFACE_AT_BASE = "export const version = 1;\n";

/** A new interface with one implementation, and a first import of `lib` from this directory. */
function surfaceAtHead(file: FilePlan, index: number): string {
  const up = "../".repeat(file.dir.split("/").length);
  return [
    `import { port } from "${up}lib/port.js";`,
    SURFACE_AT_BASE.trimEnd(),
    `export interface Port${index} { run(): number }`,
    `export class Adapter${index} implements Port${index} { run() { return port; } }`,
    "",
  ].join("\n");
}

function toSnapshot(plan: Plan): RepoAnalysisSnapshot {
  const surfaces = plan.files.flatMap((file, index) =>
    file.kind === "surface" ? [{ ...toPrFile(file), content: surfaceAtHead(file, index) }] : [],
  );
  return {
    trackedFiles: [LIBRARY.path, ...surfaces.map(({ path }) => path)],
    repoFiles: [LIBRARY, ...surfaces.map(({ path, content }) => ({ path, content }))],
    baseFiles: surfaces.map(({ path, previousPath }) => ({
      path: previousPath ?? path,
      content: SURFACE_AT_BASE,
    })),
    changedFilePairs: surfaces.map(({ path, status, previousPath, content }) => ({
      path,
      status,
      ...(previousPath !== undefined ? { previousPath } : {}),
      baseContent: SURFACE_AT_BASE,
      headContent: content,
    })),
  };
}

const toList = (rules: ReadonlyArray<Rule>): Array<string> =>
  rules.map(({ negated, target }) => `${negated ? "!" : ""}${globOf(target)}`);

function toExpectedShape(facts: Facts): Expected {
  return {
    files: facts.files.map(({ path, classification, exclusion }) => ({
      path,
      // A classification that contradicts the exclusion is a difference of its own.
      exclusion:
        (exclusion !== undefined) === (classification === "noise")
          ? exclusion === undefined
            ? null
            : [exclusion.source, exclusion.pattern ?? null]
          : [`${classification} with exclusion ${JSON.stringify(exclusion)}`, null],
    })),
    signals: facts.risks
      .map((risk) => {
        const cited = `${risk.kind}: ${risk.evidence.map(({ path }) => path).join(", ")}`;
        if (risk.kind !== "test-deletion") return cited;
        return risk.deletedImplementations.length === 0
          ? `${cited} ${risk.severity}`
          : `${cited} ${risk.severity} with ${risk.deletedImplementations.join(", ")}`;
      })
      .sort(),
    exports: facts.files.filter((file) => file.exportChanges !== undefined).map(({ path }) => path),
    unjudged: facts.coverage.unjudged
      .flatMap(({ item, files }) => files.map((path) => `${item}: ${path}`))
      .sort(),
    verificationFiles: facts.verificationFiles,
  };
}

async function drive(
  plan: Plan,
  observe: (checkpoint: string, value: unknown) => void,
): Promise<void> {
  try {
    const facts = await analyzePrDeep(toPr(plan), {
      config: {
        ...DEFAULT_STORYBOARD_CONFIG,
        ignore: toList(plan.ignore),
        tests: toList(plan.tests),
        risk: {
          authPaths: ["guard.ts"],
          publicApiPaths: ["**/index.ts"],
          moduleDependencies: true,
        },
      },
      gitattributes: plan.attributes
        .map(({ target, set }) => `${attributeGlobOf(target)} ${set ? "" : "-"}linguist-generated`)
        .join("\n"),
      repoSnapshot: toSnapshot(plan),
      parser,
    });
    observe("facts", toExpectedShape(facts));
  } catch (error) {
    observe("threw", error instanceof Error ? `${error.name}: ${error.message}` : String(error));
  }
}

function checkParts(law: string, parts: ReadonlyArray<keyof Expected>) {
  const pick = (value: Expected): Partial<Expected> =>
    Object.fromEntries(parts.map((part) => [part, value[part]]));
  return (_plan: Plan, observations: ReadonlyArray<Observation>, expected: Expected) => {
    const seen = observations.find((obs) => obs.checkpoint === "facts");
    if (seen === undefined) {
      return violation("facts", "production returned no facts", law, {
        actual: observations.at(0)?.value,
        expected: "facts",
      });
    }
    return (
      differs(
        "facts",
        law,
        pick(seen.value as Expected),
        pick(expected),
        "the facts differed from the last matching rules",
      ) ?? pass
    );
  };
}

// ---------------------------------------------------------------------------------------------
// Constructions: named files under named lists, with generated files around them.
// ---------------------------------------------------------------------------------------------

const at = (dir: Dir, kind: KindName, movedFrom: Dir | null = null): FilePlan => ({
  dir,
  kind,
  movedFrom,
});
const under = (dir: Dir, slash = false): Target => ({ by: "directory", dir, slash });
const add = (target: Target): Rule => ({ negated: false, target });
const undo = (target: Target): Rule => ({ negated: true, target });

interface Construction {
  state: string;
  files: Array<FilePlan>;
  unchanged?: Array<Place>;
  attributes?: Array<AttributeRule>;
  ignore?: Array<Rule>;
  tests?: Array<Rule>;
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

function historiesFrom(cases: ReadonlyArray<Construction>) {
  const listsOf = ({ attributes = [], ignore = [], tests = [] }: Construction) => ({
    attributes,
    ignore,
    tests,
  });
  return {
    states: cases.map((c) => c.state),
    constructed: cases.map((c) => ({
      name: c.state,
      enters: [c.state],
      build: (base: Plan): Plan => {
        const taken = new Set(c.files.map(pathOf));
        return {
          files: [...c.files, ...base.files.filter((file) => !taken.has(pathOf(file)))].slice(0, 4),
          unchanged: c.unchanged ?? base.unchanged,
          ...listsOf(c),
        };
      },
    })),
    reached: (plan: Plan): Array<string> =>
      cases
        .filter(
          (c) =>
            c.files.every((file) => plan.files.some((other) => same(file, other))) &&
            (c.unchanged === undefined || same(c.unchanged, plan.unchanged)) &&
            same(listsOf(c), {
              attributes: plan.attributes,
              ignore: plan.ignore,
              tests: plan.tests,
            }),
        )
        .map((c) => c.state),
  };
}

/** A calibration that reports the model's facts with one part replaced. */
const reporting =
  (corrupt: (expected: Expected) => Partial<Expected>) =>
  (plan: Plan, observe: (checkpoint: string, value: unknown) => void): void => {
    const expected = model(plan);
    observe("facts", { ...expected, ...corrupt(expected) });
  };

// ---------------------------------------------------------------------------------------------
// Law: the last matching rule decides whether a file is excluded.
// ---------------------------------------------------------------------------------------------

const API: Target = { by: "directory-name", name: "api" };
const generated = (target: Target): AttributeRule => ({ target, set: true });

const EXCLUSION_CASES = historiesFrom([
  { state: "no lists", files: [at("app", "login"), at("fixtures", "login"), at("app", "marked")] },
  {
    state: "directories that hold ordinary code",
    files: [at("app/generated", "login"), at("vendor", "login"), at("dist", "login")],
  },
  {
    state: "an ignored directory",
    files: [at("examples", "login"), at("examples/api", "login"), at("app", "login")],
    ignore: [add(under("examples"))],
  },
  {
    state: "a directory written with a final slash",
    files: [at("examples", "login"), at("examples/api", "login"), at("app", "login")],
    ignore: [add(under("examples", true))],
  },
  {
    state: "an exception inside an ignored directory",
    files: [at("examples", "login"), at("examples/api", "login")],
    ignore: [add(under("examples")), undo(under("examples/api"))],
  },
  {
    state: "an exception written before the rule it would undo",
    files: [at("examples/api", "login")],
    ignore: [undo(under("examples/api")), add(under("examples"))],
  },
  {
    state: "ignored again after an exception",
    files: [at("examples/api", "login"), at("examples/api", "schema")],
    ignore: [
      add(under("examples")),
      undo(under("examples/api")),
      add({ by: "extension", ext: "ts" }),
    ],
  },
  {
    state: "an exception to a built-in path rule",
    files: [at("fixtures", "login"), at("app", "snapshot")],
    ignore: [undo(under("fixtures"))],
  },
  {
    state: "an exception to a generated-code marker",
    files: [at("app", "marked")],
    ignore: [undo({ by: "file-name", kind: "marked" })],
  },
  {
    state: "an exception to .gitattributes",
    files: [at("app/api", "login"), at("examples/api", "login")],
    attributes: [generated(API)],
    ignore: [undo(under("app/api"))],
  },
  {
    state: "a listed file that .gitattributes and a built-in rule also name",
    files: [at("fixtures", "login")],
    attributes: [generated(under("fixtures"))],
    ignore: [add(under("fixtures"))],
  },
  {
    state: ".gitattributes over a built-in rule",
    files: [at("fixtures", "login")],
    attributes: [generated(under("fixtures"))],
  },
  {
    state: ".gitattributes unset over a built-in rule",
    files: [at("fixtures", "login"), at("app", "login")],
    attributes: [
      generated({ by: "extension", ext: "ts" }),
      { target: { by: "extension", ext: "ts" }, set: false },
    ],
  },
  {
    state: "two .gitattributes lines that both set it",
    files: [at("app/api", "login")],
    attributes: [generated(under("app")), generated(API)],
  },
  { state: "two built-in rules on one file", files: [at("fixtures", "snapshot")] },
]);

oracleProperty({
  id: "ignore-last-match-decides",
  owns: [
    "src/core/analyze/analyze-pr.ts",
    "src/core/analyze/verification-changes.ts",
    "src/core/analyze/coverage.ts",
    "src/core/analyze/public-api.ts",
    "src/core/analyze/over-engineering.ts",
    "src/core/analyze/module-dependencies.ts",
  ],
  law: {
    statement:
      "For every changed file, the last matching rule of the built-in rules, .gitattributes, and the ignore list, in that order, decides whether the file is excluded, and an excluded file carries that rule's source and glob.",
    authority: `${DECISION}: the ignore list comes after the built-in rules and .gitattributes, the last match decides, a line starting with ! undoes the rules before it, a glob ending in / covers everything inside, and generated/, vendor/, and dist/ are no longer built in`,
    limits: `${LIMITS} A generated-code marker has no glob. An unset linguist-generated undoes only .gitattributes lines, never a built-in rule.`,
  },
  histories: {
    arbitrary: plans({ attributes: attributesArb, ignore: rulesArb }),
    runs: 100,
    fixedSeeds: [187],
    states: EXCLUSION_CASES.states,
    constructed: EXCLUSION_CASES.constructed,
  },
  model,
  reached: EXCLUSION_CASES.reached,
  driver: drive,
  check: checkParts("ignore-last-match-decides", ["files"]),
  calibrations: [
    {
      name: "rejects an exception that is not applied",
      law: "ignore-last-match-decides",
      history: { constructed: "an exception inside an ignored directory" },
      driver: reporting(({ files }) => ({
        files: files.map((file) => ({ ...file, exclusion: ["config", "examples/**"] })),
      })),
    },
    {
      name: "rejects an exclusion that names the wrong source",
      law: "ignore-last-match-decides",
      history: { constructed: "a listed file that .gitattributes and a built-in rule also name" },
      driver: reporting(({ files }) => ({
        files: files.map((file) => ({ ...file, exclusion: ["built-in", "**/fixtures/**"] })),
      })),
    },
  ],
});

// ---------------------------------------------------------------------------------------------
// Law: an ignored file raises only a secret or a change to Behavvy's settings.
// ---------------------------------------------------------------------------------------------

const SILENCE_CASES = historiesFrom([
  ...KIND_NAMES.map((kind) => ({
    state: `an ignored ${kind} file`,
    files: [at("examples", kind)],
    ignore: [add({ by: "file-name" as const, kind })],
  })),
  {
    state: "files that only built-in rules exclude",
    files: [at("fixtures", "login"), at("fixtures", "schema"), at("fixtures", "migration")],
  },
  {
    state: "more files that only built-in rules exclude",
    files: [at("fixtures", "deploy"), at("fixtures", "manifest"), at("fixtures", "guarded")],
  },
  {
    state: "a surface and a deleted test that only a built-in rule excludes",
    files: [at("fixtures", "surface"), at("fixtures", "engineTest"), at("fixtures", "engine")],
  },
  {
    state: "an ignored test beside untested code",
    files: [at("app", "large"), at("qa", "spec")],
    ignore: [add(under("qa"))],
  },
  {
    state: "an ignored implementation of a deleted test",
    files: [at("app", "engineTest"), at("examples", "engine")],
    ignore: [add(under("examples"))],
  },
  {
    state: "a rewrite of two snapshots",
    files: [at("app", "snapshot"), at("qa", "snapshot")],
  },
  {
    state: "a rewrite of two snapshots, one of them ignored",
    files: [at("app", "snapshot"), at("qa", "snapshot")],
    ignore: [add(under("qa"))],
  },
  {
    state: "an ignored deployment file beside another",
    files: [at("app", "deploy"), at("examples", "deploy")],
    ignore: [add(under("examples"))],
  },
  {
    state: "a snapshot and a fixture brought back",
    files: [at("app", "snapshot"), at("fixtures", "login"), at("fixtures", "surface")],
    ignore: [undo({ by: "extension", ext: "snap" }), undo(under("fixtures"))],
  },
]);

oracleProperty({
  id: "ignored-files-raise-nothing",
  owns: [
    "src/core/analyze/analyze-pr.ts",
    "src/core/analyze/verification-changes.ts",
    "src/core/analyze/coverage.ts",
    "src/core/analyze/public-api.ts",
    "src/core/analyze/over-engineering.ts",
    "src/core/analyze/module-dependencies.ts",
  ],
  law: {
    statement:
      "For every changed file that the ignore list excludes, no signal and no unjudged item cites it except a suspected secret or a change to Behavvy's own settings, and a file that only another rule excludes still raises the signals of its path and patch.",
    authority: `${DECISION}: an ignored file raises no signal, even one that risk.auth_paths names, except secret-suspect and a change to Behavvy's settings; a file that a built-in rule or .gitattributes excludes keeps its signals`,
    limits: `${LIMITS} That an unchanged ignored file is not read is checked by worktree.test.ts. verificationFiles does not look at the ignore list.`,
  },
  histories: {
    arbitrary: plans({ attributes: attributesArb, ignore: rulesArb }),
    runs: 100,
    fixedSeeds: [187],
    states: SILENCE_CASES.states,
    constructed: SILENCE_CASES.constructed,
  },
  model,
  reached: SILENCE_CASES.reached,
  driver: drive,
  check: checkParts("ignored-files-raise-nothing", ["signals", "exports", "unjudged"]),
  calibrations: [
    {
      name: "rejects a signal from an ignored path",
      law: "ignored-files-raise-nothing",
      history: { constructed: "an ignored guarded file" },
      driver: reporting(({ signals }) => ({
        signals: [...signals, "auth-permission: examples/guard.ts"].sort(),
      })),
    },
    {
      name: "rejects a secret lost in an ignored file",
      law: "ignored-files-raise-nothing",
      history: { constructed: "an ignored secret file" },
      driver: reporting(({ signals }) => ({
        signals: signals.filter((signal) => !signal.startsWith("secret-suspect")),
      })),
    },
  ],
});

// ---------------------------------------------------------------------------------------------
// Law: a moved file is ignored only when both of its paths are.
// ---------------------------------------------------------------------------------------------

const MOVE_CASES = historiesFrom([
  {
    state: "a move into an ignored directory",
    files: [at("examples", "login", "app")],
    ignore: [add(under("examples"))],
  },
  {
    state: "a move out of an ignored directory",
    files: [at("app", "login", "examples")],
    ignore: [add(under("examples"))],
  },
  {
    state: "a move inside an ignored directory",
    files: [at("examples/api", "login", "examples")],
    ignore: [add(under("examples"))],
  },
  {
    state: "a move between two ignored directories",
    files: [at("qa", "login", "examples")],
    ignore: [add(under("examples")), add(under("qa"))],
  },
  {
    state: "a move from an exception into an ignored directory",
    files: [at("examples", "login", "examples/api")],
    ignore: [add(under("examples")), undo(under("examples/api"))],
  },
  {
    state: "a move into an exception",
    files: [at("examples/api", "login", "examples")],
    ignore: [add(under("examples")), undo(under("examples/api"))],
  },
  {
    state: "a move into a directory that a built-in rule also excludes",
    files: [at("fixtures", "login", "app")],
    ignore: [add(under("fixtures"))],
  },
]);

oracleProperty({
  id: "ignore-covers-a-move-at-both-ends",
  owns: [
    "src/core/analyze/analyze-pr.ts",
    "src/core/analyze/verification-changes.ts",
    "src/core/analyze/coverage.ts",
    "src/core/analyze/public-api.ts",
    "src/core/analyze/over-engineering.ts",
    "src/core/analyze/module-dependencies.ts",
  ],
  law: {
    statement:
      "For every moved file, the ignore list excludes it only when the last match for its path at base and the last match for its path at head both ignore it; otherwise the other rules decide as if the list did not ignore it.",
    authority: `${DECISION}: a moved file is ignored only when both its old and its new path match`,
    limits: `${LIMITS} A path at base that only a built-in rule or .gitattributes names does not count as ignored.`,
  },
  histories: {
    arbitrary: plans({ file: movedFileArb, ignore: rulesArb }),
    runs: 100,
    fixedSeeds: [187],
    states: MOVE_CASES.states,
    constructed: MOVE_CASES.constructed,
  },
  model,
  reached: MOVE_CASES.reached,
  driver: drive,
  check: checkParts("ignore-covers-a-move-at-both-ends", ["files", "signals"]),
  calibrations: [
    {
      name: "rejects ignoring a file that left the product",
      law: "ignore-covers-a-move-at-both-ends",
      history: { constructed: "a move into an ignored directory" },
      driver: reporting(({ files }) => ({
        files: files.map((file) => ({ ...file, exclusion: ["config", "examples/**"] })),
        signals: [],
      })),
    },
  ],
});

// ---------------------------------------------------------------------------------------------
// Law: the last matching rule decides whether a file is a test.
// ---------------------------------------------------------------------------------------------

const ROLE_CASES = historiesFrom([
  ...KIND_NAMES.flatMap((kind) => [
    { state: `a ${kind} file in a tests glob`, files: [at("qa", kind)], tests: [add(under("qa"))] },
    {
      state: `a ${kind} file undone from tests/`,
      files: [at("tests", kind)],
      tests: [undo(under("tests"))],
    },
    { state: `a ${kind} file in tests/`, files: [at("tests", kind)] },
  ]),
  { state: "code in e2e/", files: [at("e2e", "login"), at("e2e", "schema")] },
  {
    state: "a helper undone inside a tests glob",
    files: [at("examples/api", "login"), at("examples", "login")],
    tests: [add(under("examples")), undo(under("examples/api"))],
  },
  {
    state: "a test input listed as a test",
    files: [at("testdata", "login"), at("testdata", "migration")],
    tests: [add(under("testdata", true))],
  },
  {
    state: "a test input undone",
    files: [at("testdata", "login"), at("testdata", "migration")],
    tests: [undo(under("testdata"))],
  },
  {
    state: "unchanged files in and out of a tests glob",
    files: [at("app", "login")],
    unchanged: [
      { dir: "qa", kind: "login" },
      { dir: "app", kind: "large" },
    ],
    tests: [add(under("qa"))],
  },
  {
    state: "an unchanged test name undone",
    files: [at("app", "login")],
    unchanged: [{ dir: "app", kind: "spec" }],
    tests: [undo(under("app"))],
  },
  {
    state: "untested code beside a listed test",
    files: [at("app", "large"), at("qa", "login")],
    tests: [add(under("qa"))],
  },
  {
    state: "untested code beside a listed document",
    files: [at("app", "large"), at("qa", "doc"), at("qa", "data")],
    tests: [add(under("qa"))],
  },
  {
    state: "a deleted test beside its deleted implementation",
    files: [at("app", "engineTest"), at("app", "engine")],
  },
  {
    state: "a deleted implementation in a tests glob",
    files: [at("app", "engineTest"), at("qa", "engine")],
    tests: [add(under("qa"))],
  },
  {
    state: "a deleted test name undone beside a listed test of the same subject",
    files: [at("app", "engineTest"), at("qa", "engine")],
    tests: [add(under("qa")), undo(under("app"))],
  },
]);

oracleProperty({
  id: "tests-last-match-decides",
  owns: [
    "src/core/analyze/analyze-pr.ts",
    "src/core/analyze/verification-changes.ts",
    "src/core/analyze/coverage.ts",
    "src/core/analyze/public-api.ts",
    "src/core/analyze/over-engineering.ts",
    "src/core/analyze/module-dependencies.ts",
  ],
  law: {
    statement:
      "For every file, the last matching rule of the built-in test rules and the tests list, in that order, decides whether it is a test, and every signal, export change, unjudged item, and verification file follows that one answer.",
    authority: `${DECISION}: the tests list comes after the built-in test rules, the last match decides, a line starting with ! undoes the rules before it, and e2e/ is no longer built in`,
    limits: `${LIMITS} A document or data file in a tests glob is no test code. A code file there counts as a verification file even when it is a helper, and a file under testdata/ stays a test input unless a ! line undoes it.`,
  },
  histories: {
    arbitrary: plans({ tests: rulesArb }),
    runs: 100,
    fixedSeeds: [187],
    states: ROLE_CASES.states,
    constructed: ROLE_CASES.constructed,
  },
  model,
  reached: ROLE_CASES.reached,
  driver: drive,
  check: checkParts("tests-last-match-decides", [
    "signals",
    "exports",
    "unjudged",
    "verificationFiles",
  ]),
  calibrations: [
    {
      name: "rejects a listed test that no behavior can cite",
      law: "tests-last-match-decides",
      history: { constructed: "a login file in a tests glob" },
      driver: reporting(({ verificationFiles }) => ({
        verificationFiles: verificationFiles.filter((path) => path !== "qa/login.ts"),
      })),
    },
    {
      name: "rejects a detector that keeps the built-in answer",
      law: "tests-last-match-decides",
      history: { constructed: "a login file undone from tests/" },
      driver: reporting(({ signals }) => ({
        signals: signals.filter((signal) => signal !== "auth-permission: tests/login.ts"),
      })),
    },
  ],
});
