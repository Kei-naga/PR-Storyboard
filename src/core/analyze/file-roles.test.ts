import { describe, expect, it } from "vitest";
import {
  ALL_CONTENTS,
  ALL_FLAVORS,
  ALL_PREFIXES,
  type Area,
  expectedRisks,
  GUARDED_AUTH_PATHS,
  isCodeFile,
  isCollectedTestFile,
  isCommentOnly,
  isDataFile,
  isDocFile,
  isDotenvFile,
  isTestCodeFile,
  isTestFile,
  type RoleFile,
  renderPatch,
  renderPath,
  STEMS,
  type Status,
  subjectOf,
} from "../../../oracles/analyze/file-roles-model.js";
import { analyzePr } from "./analyze-pr.js";
import {
  createFileRoles,
  DEFAULT_FILE_ROLES,
  isCommentOnlyPatch,
  isDocPath,
  isDotenvPath,
} from "./file-roles.js";

const { fileSubject, isCodePath, isCollectedTestPath, isTestCodePath, isTestPath } =
  DEFAULT_FILE_ROLES;

// The approved role conventions, every one of them, checked against the model that
// oracles/analyze/risk-file-roles.oracle.test.ts uses with a few representative paths.

const PREFIXED_AREAS: ReadonlyArray<Area> = [
  "core",
  "auth",
  "config",
  "migrations",
  "migrate",
  "guarded",
  // Files directly in the prefix directory, and snapshots under `__snapshots__/`.
  "root",
  "snapshots",
];
// `.github/` and the noise areas exist only at the repository root.
const ROOT_AREAS: ReadonlyArray<Area> = ["github-workflows", "github-scripts", "fixtures", "mocks"];
const STATUSES: ReadonlyArray<Status> = ["added", "modified", "deleted"];

function file(overrides: Partial<RoleFile>): RoleFile {
  return {
    prefix: "",
    area: "core",
    stem: "engine",
    flavor: "ts:plain",
    status: "modified",
    content: "code",
    additions: 5,
    deletions: 1,
    sep: "/",
    ...overrides,
  };
}

// Each flavor is a test of its own: all paths in one test come close to the time limit on a slow CI
// runner.
function* everyPath(flavor: string): Generator<RoleFile> {
  for (const stem of STEMS) {
    for (const sep of ["/", "\\"] as const) {
      for (const prefix of ALL_PREFIXES) {
        for (const area of PREFIXED_AREAS) yield file({ prefix, area, stem, flavor, sep });
      }
      for (const area of ROOT_AREAS) yield file({ area, stem, flavor, sep });
    }
  }
}

// Collects every disagreement so that one failure names all the paths it affects.
function mismatches(files: Iterable<RoleFile>, differs: (f: RoleFile) => string | undefined) {
  const found: Array<string> = [];
  for (const f of files) {
    const difference = differs(f);
    if (difference !== undefined) found.push(difference);
  }
  return found;
}

const compare = (name: string, actual: unknown, expected: unknown) =>
  actual === expected ? undefined : `${name}: got ${String(actual)}, expected ${String(expected)}`;

describe.each(ALL_FLAVORS)("path roles of %s", (flavor) => {
  it("decide test, doc, test code, code, and .env files by every approved convention", () => {
    const found = mismatches(everyPath(flavor), (f) => {
      const path = renderPath(f);
      const code =
        !isTestFile(f) && !isDocFile(f) && !isDataFile(f) && !f.area.startsWith("github-");
      const differences = [
        compare("test", isTestPath(path), isTestFile(f)),
        compare("doc", isDocPath(path), isDocFile(f)),
        compare("test code", isTestCodePath(path), isTestCodeFile(f)),
        compare("collected test", isCollectedTestPath(path), isCollectedTestFile(f)),
        compare("code", isCodePath(path), code),
        compare(".env", isDotenvPath(path), isDotenvFile(f)),
      ].filter((d) => d !== undefined);
      return differences.length === 0 ? undefined : `${path}: ${differences.join("; ")}`;
    });
    expect(found).toEqual([]);
  });

  it("name the subject a test deletion pairs by, for test code and code files", () => {
    const paired = [...everyPath(flavor)].filter((f) => isTestCodeFile(f) || isCodeFile(f));
    const found = mismatches(paired, (f) => {
      const path = renderPath(f);
      const difference = compare("subject", fileSubject(path), subjectOf(f));
      return difference === undefined ? undefined : `${path}: ${difference}`;
    });
    expect(found).toEqual([]);
  });
});

describe("comment-only diffs", () => {
  it("are whole comments in the file's own syntax, with a changed line inside a hunk", () => {
    const diffs = ALL_FLAVORS.flatMap((flavor) =>
      STEMS.flatMap((stem) =>
        ALL_CONTENTS.flatMap((content) =>
          STATUSES.map((status) => file({ flavor, stem, content, status })),
        ),
      ),
    ).filter((f) => !isDocFile(f));
    const found = mismatches(diffs, (f) => {
      const difference = compare(
        "comment-only",
        isCommentOnlyPatch(renderPath(f), renderPatch(f)),
        isCommentOnly(f),
      );
      return difference === undefined
        ? undefined
        : `${f.flavor} ${f.stem} ${f.content} ${f.status}: ${difference}`;
    });
    expect(found).toEqual([]);
  });
});

describe("analyzePr follows the role under every convention", () => {
  const KINDS = ["auth-permission", "config-env", "db-migration"];

  function signals(f: RoleFile) {
    const patch = renderPatch(f);
    const facts = analyzePr(
      {
        schemaVersion: 3,
        repo: "example/pr-storyboard",
        pullRequest: {
          number: 32,
          title: "Touch one file",
          body: "",
        },
        baseSha: "1111111",
        headSha: "2222222",
        commits: [{ sha: "2222222", message: "Touch one file" }],
        files: [
          {
            path: renderPath(f),
            status: f.status,
            additions: f.additions,
            deletions: f.deletions,
            ...(patch !== undefined ? { patch } : {}),
          },
        ],
      },
      {
        config: {
          language: "ja",
          ignore: [],
          tests: [],
          risk: { authPaths: [...GUARDED_AUTH_PATHS] },
          limits: { maxChangedLines: 20_000 },
        },
      },
    );
    const actual = facts.risks
      .filter((risk) => KINDS.includes(risk.kind))
      .map((risk) => `${risk.kind} ${risk.severity}`)
      .sort();
    const expected = expectedRisks({ files: [f] })
      .filter((risk) => KINDS.includes(risk.kind))
      .map((risk) => `${risk.kind} ${risk.severity}`)
      .sort();
    const same = actual.join(",") === expected.join(",");
    return same
      ? undefined
      : `${renderPath(f)} ${f.content} ${f.status}: got [${actual}], expected [${expected}]`;
  }

  it.each(ALL_FLAVORS)(
    "for every path of %s, in the areas that raise auth, config, and migration signals",
    (flavor) => {
      const files = ALL_PREFIXES.flatMap((prefix) =>
        (["core", "auth", "config", "migrations"] as const).flatMap((area) =>
          (["engine", "security"] as const).map((stem) => file({ prefix, area, stem, flavor })),
        ),
      );
      expect(mismatches(files, signals)).toEqual([]);
    },
  );

  it.each(ALL_FLAVORS)(
    "for every kind of diff to %s, including comments, disguised lines, and broken blocks",
    (flavor) => {
      const files = STEMS.flatMap((stem) =>
        ALL_CONTENTS.flatMap((content) =>
          STATUSES.flatMap((status) =>
            (["auth", "config"] as const).map((area) =>
              file({ area, stem, flavor, content, status }),
            ),
          ),
        ),
      );
      expect(mismatches(files, signals)).toEqual([]);
    },
  );
});

describe("the tests a repository lists", () => {
  it("decide a file's roles after the built-in conventions, and the last match wins", () => {
    const roles = createFileRoles(["qa/", "!qa/helpers/**", "!tests/**", "tests/kept.ts"]);
    const paths = ["qa/login.ts", "qa/helpers/page.ts", "tests/a.test.ts", "tests/kept.ts"];
    expect(paths.map(roles.isTestPath)).toEqual([true, false, false, true]);
    expect(paths.map(roles.isTestCodePath)).toEqual([true, false, false, true]);
    expect(paths.map(roles.isCollectedTestPath)).toEqual([true, false, false, true]);
    expect(paths.map(roles.isCodePath)).toEqual([false, true, true, false]);
  });

  it("never make a doc, a data file, or a snapshot evidence that a behavior is verified", () => {
    const roles = createFileRoles(["qa/**"]);
    for (const path of ["qa/plan.md", "qa/cases.json", "qa/__snapshots__/a.snap"]) {
      expect(roles.isTestPath(path), path).toBe(true);
      expect(roles.isCollectedTestPath(path), path).toBe(false);
    }
  });

  it("can take a test input directory back", () => {
    const roles = createFileRoles(["!testdata/**"]);
    expect(DEFAULT_FILE_ROLES.isTestInputPath("testdata/a.go")).toBe(true);
    expect(roles.isTestInputPath("testdata/a.go")).toBe(false);
    expect(roles.isCodePath("testdata/a.go")).toBe(true);
  });
});

// Names and diffs the model does not render, at the edges of the same rules.
describe("edges outside the model's grammar", () => {
  it.each([
    // Not a test, so its marker-like ending is part of the name.
    ["bin/engine_test", "engine_test"],
    // A dotted test marker is removed even where the language also has CamelCase markers.
    ["src/engine.test.kt", "engine"],
    ["src/Engine_test.java", "Engine"],
  ])("fileSubject(%s) is %s", (path, subject) => {
    expect(fileSubject(path)).toBe(subject);
  });

  it("does not take a block comment that a new hunk interrupts for comment-only", () => {
    const patch = ["@@ -1,0 +1,1 @@", "+/* start", "@@ -10,0 +11,1 @@", "+end */"].join("\n");
    expect(isCommentOnlyPatch("src/auth/engine.ts", patch)).toBe(false);
  });

  it.each<[string, boolean, Array<string>]>([
    ["text on the closing line", true, [" /**", "- * Old. */", "+ * New. */"]],
    ["bare stars", true, [" /**", "+ *", "+ **", " */"]],
    [
      "a trailing newline marker",
      true,
      ["  * a", "-  */", "\\ No newline at end of file", "+  */"],
    ],
    ["an unchanged closing line with code behind it", true, ["- * a", "+ * b", "  */ call();"]],
    ["a changed closing line with code behind it", false, [" /**", "- */ a();", "+ */ b();"]],
    ["pointer writes that fill the hunk", false, ["-*ptr = 1;", "+*ptr = 2;"]],
    ["pointer writes after an opening line", false, [" /* note", "+**ptr = 2;"]],
    ["lines added after the closing line", false, [" /**", "  * a", "  */", "+ * b"]],
    ["a second closing line", false, [" /**", "+ */", "  */"]],
    ["an opening line that is itself new", false, ["+/**", "  * a", "+ * b", "  */"]],
    ["a comment that opens and closes before the run", false, [" /* a */", "+ * b", " x"]],
    ["a run cut off by code", false, [" /**", "  * a", " x = 1", "+ * b", " y"]],
    ["code beside the comment line", false, [" /**", "+ * a", " */", "+call();"]],
    ["a run at the start of the hunk", false, ["+ * b", " x = 1"]],
    ["no changed line", false, [" /**", "  * a", "  */"]],
  ])("with %s, comment-only is %s", (_name, expected, lines) => {
    const patch = ["@@ -1,9 +1,9 @@", ...lines, ""].join("\n");
    expect(isCommentOnlyPatch("src/auth/engine.ts", patch)).toBe(expected);
  });

  it("does not tie a run of star lines to a comment in another hunk", () => {
    const patch = ["@@ -1,1 +1,1 @@", " /**", "@@ -10,1 +10,2 @@", "+ * b", " x"].join("\n");
    expect(isCommentOnlyPatch("src/auth/engine.ts", patch)).toBe(false);
  });
});
