// Test-free companion of risk-file-roles.oracle.test.ts: the history grammar and the model that
// predicts how a file's role (test, doc, code) shapes the deterministic risk signals. Kept out of
// the oracle file so probe scripts can import it without registering tests.

import fc from "fast-check";

/**
 * A file extension. `MD`, `YAML`, and `DOTENV` are upper-case spellings, `none` is a name without
 * any dot, `dotfile` is a name such as `.engine`, `dotenv` is a `.env.*` file, `txt` is an
 * extension with no known comment syntax, and `snap` is a snapshot of a test.
 */
export type Ext =
  | "ts"
  | "tsx"
  | "js"
  | "py"
  | "go"
  | "rs"
  | "java"
  | "kt"
  | "scala"
  | "groovy"
  | "cs"
  | "rb"
  | "php"
  | "swift"
  | "dart"
  | "exs"
  | "cc"
  | "hs"
  | "sql"
  | "html"
  | "md"
  | "MD"
  | "mdx"
  | "rst"
  | "adoc"
  | "yml"
  | "yaml"
  | "YAML"
  | "json"
  | "toml"
  | "ini"
  | "cfg"
  | "none"
  | "dotfile"
  | "dotenv"
  | "DOTENV"
  | "txt"
  | "snap";

/**
 * How a file is named: `plain`, a TypeScript declaration file, an extensionless file named `test`
 * or `docs` after a test or doc directory (`bare-*`), or a test convention from the approved list. A convention is a test only where the list allows it, so `camel-test` on `ts`
 * (`engineTest.ts`) and `test-prefix` on `ts` (`test_engine.ts`) are production look-alikes.
 */
export type Naming =
  | "plain"
  | "bare-test"
  | "bare-docs"
  | "declaration"
  | "dot-test"
  | "dot-spec"
  | "dot-test-d"
  | "dot-cy"
  | "underscore-test"
  | "test-prefix"
  | "underscore-spec"
  | "underscore-unittest"
  | "camel-test"
  | "camel-tests"
  | "camel-it"
  | "camel-spec"
  | "camel-suite"
  | "conftest";

/** Root directory of a file. Test directories, docs directories, or a look-alike that is neither. */
export type Prefix =
  | ""
  | "tests"
  | "test"
  | "__tests__"
  | "e2e"
  | "testdata"
  | "integration_test"
  | "test_driver"
  | "Tests"
  | "src/test"
  | "src/androidTest"
  | "src/commonTest"
  | "src/jvmTest"
  | "src/androidUnitTest"
  | "src/androidInstrumentedTest"
  | "src/jsTest"
  | "src/iosTest"
  | "src/nativeTest"
  | "src/unitTest"
  | "src/integrationTest"
  | "src/functionalTest"
  | "src/abTest"
  | "Foo.Tests"
  | "Foo.UnitTests"
  | "Foo.IntegrationTests"
  | "spec"
  | "docs"
  | "Docs"
  | "testing";

/** The directory under the prefix, which decides the path-based risk the file is a candidate for. */
export type Area =
  | "core"
  | "auth"
  | "config"
  | "migrations"
  | "migrate"
  | "guarded"
  | "github-workflows"
  | "github-scripts"
  | "fixtures"
  | "mocks"
  | "root"
  | "snapshots";

export type Stem = "engine" | "security" | "session" | "latest" | "widget";
export type Separator = "/" | "\\";
/**
 * What the diff changes. `headed-comment` is `comment` with the `---`/`+++` file headers of a local
 * `git diff`, `context` is a hunk with no changed line (the GitHub API omits headers), `disguised`
 * adds executable lines that begin with another language's comment marker (or with `++ `/`-- `,
 * which render as `+++ `/`--- ` inside a hunk), `commented-out` wraps or unwraps an unchanged
 * code line in comment markers, and `broken-block` is a block comment that does not stay within
 * one run of changed lines: it closes in a later hunk, switches from removed to added lines while
 * open, or has code after its close. `doc-line` edits lines that start with `*` inside a block
 * comment, whose opening or closing line shows as an unchanged line or not at all, and `star-code`
 * changes lines that start with `*` where the diff does not show them to be a comment, or changes
 * what an unchanged comment covers.
 */
export type Content =
  | "code"
  | "comment"
  | "headed-comment"
  | "mixed"
  | "env"
  | "disguised"
  | "commented-out"
  | "broken-block"
  | "doc-line"
  | "star-code"
  | "context"
  | "none";
export type Status = "added" | "modified" | "deleted";

export interface RoleFile {
  prefix: Prefix;
  area: Area;
  stem: Stem;
  /** `${Ext}:${Naming}`, one of the namings valid for that extension. */
  flavor: string;
  status: Status;
  content: Content;
  additions: number;
  deletions: number;
  /** The path separator; production must read `src\auth\x.ts` as `src/auth/x.ts`. */
  sep: Separator;
}

export interface RolePlan {
  files: ReadonlyArray<RoleFile>;
}

export interface ExpectedRisk {
  kind: string;
  severity: string;
  title: string;
  detail: string | null;
  evidence: ReadonlyArray<string>;
}

/** The glob in `risk.authPaths` that every history configures; it names the `guarded` area. */
export const GUARDED_AUTH_PATHS: ReadonlyArray<string> = ["**/guarded/**"];

// Snapshots are noise to every risk detector, so the role conventions that the risk laws and
// `src/core/analyze/file-roles.test.ts` sweep leave them out; only the verification grammar draws
// them (`VERIFICATION_FLAVORS`).
const NAMINGS_BY_EXT: Readonly<Record<Exclude<Ext, "snap">, ReadonlyArray<Naming>>> = {
  ts: [
    "plain",
    "declaration",
    "dot-test",
    "dot-spec",
    "dot-test-d",
    "dot-cy",
    "camel-test",
    "camel-tests",
    "camel-spec",
    "test-prefix",
  ],
  tsx: ["plain", "dot-test", "dot-spec", "dot-cy"],
  js: ["plain", "dot-test", "dot-spec", "dot-cy"],
  py: ["plain", "test-prefix", "underscore-test", "conftest", "camel-test"],
  go: ["plain", "underscore-test"],
  rs: ["plain"],
  java: ["plain", "camel-test", "camel-tests", "camel-it", "camel-spec"],
  kt: ["plain", "camel-test", "camel-tests", "camel-spec"],
  scala: ["plain", "camel-spec", "camel-suite", "camel-test"],
  groovy: ["plain", "camel-spec", "camel-test"],
  cs: ["plain", "camel-test", "camel-tests"],
  rb: ["plain", "underscore-spec", "underscore-test"],
  php: ["plain", "camel-test"],
  swift: ["plain", "camel-tests"],
  dart: ["plain", "underscore-test"],
  exs: ["plain", "underscore-test"],
  cc: ["plain", "underscore-test", "underscore-unittest"],
  hs: ["plain", "camel-spec"],
  sql: ["plain", "dot-test", "underscore-test"],
  html: ["plain"],
  md: ["plain"],
  MD: ["plain"],
  mdx: ["plain"],
  rst: ["plain"],
  adoc: ["plain"],
  yml: ["plain"],
  yaml: ["plain"],
  YAML: ["plain"],
  json: ["plain"],
  toml: ["plain"],
  ini: ["plain"],
  cfg: ["plain"],
  none: ["plain", "bare-test", "bare-docs"],
  dotfile: ["plain"],
  dotenv: ["plain", "dot-test"],
  DOTENV: ["plain", "dot-test"],
  txt: ["plain"],
};

export const ALL_FLAVORS: ReadonlyArray<string> = Object.entries(NAMINGS_BY_EXT).flatMap(
  ([ext, namings]) => namings.map((naming) => `${ext}:${naming}`),
);

// The approved test directories. `spec/` is a test directory for Ruby only; `testing/` and
// `src/abTest/` are look-alikes that the convention list leaves out.
const TEST_PREFIXES: ReadonlySet<Prefix> = new Set<Prefix>([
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
]);

// Doc and data extensions compare without regard to case, so `MD` and `YAML` belong here.
const DOC_EXTS: ReadonlySet<string> = new Set(["md", "mdx", "rst", "adoc"]);
const DATA_EXTS: ReadonlySet<string> = new Set([
  "yml",
  "yaml",
  "json",
  "toml",
  "ini",
  "cfg",
  "dotenv",
]);
const CAMEL_EXTS: ReadonlySet<Ext> = new Set<Ext>([
  "java",
  "kt",
  "scala",
  "groovy",
  "cs",
  "php",
  "swift",
  "hs",
]);
const CAMEL_NAMINGS: ReadonlySet<Naming> = new Set<Naming>([
  "camel-test",
  "camel-tests",
  "camel-it",
  "camel-spec",
  "camel-suite",
]);
// Which CamelCase suffix is a test name depends on the language: `EngineSpec.java` and
// `EngineTest.scala` are look-alikes.
const CAMEL_TEST_NAMINGS: Readonly<Partial<Record<Ext, ReadonlyArray<Naming>>>> = {
  java: ["camel-test", "camel-tests", "camel-it"],
  kt: ["camel-test", "camel-tests", "camel-spec"],
  scala: ["camel-spec", "camel-suite"],
  groovy: ["camel-spec", "camel-test"],
  cs: ["camel-test", "camel-tests"],
  php: ["camel-test"],
  swift: ["camel-tests"],
  hs: ["camel-spec"],
};
const AUTH_KEYWORD_STEMS: ReadonlySet<Stem> = new Set<Stem>(["security", "session"]);
const NOISE_AREAS: ReadonlySet<Area> = new Set<Area>(["fixtures", "mocks"]);

/** The comment syntax of a file's language; it decides what a comment line looks like. */
type CommentFamily = "c" | "cpp" | "hash" | "dash" | "haskell" | "markup" | "rst" | "unknown";

const FAMILY_BY_EXT: Readonly<Record<string, CommentFamily>> = {
  ts: "c",
  tsx: "c",
  js: "c",
  go: "c",
  rs: "c",
  java: "c",
  kt: "c",
  scala: "c",
  groovy: "c",
  cs: "c",
  php: "c",
  swift: "c",
  dart: "c",
  cc: "cpp",
  json: "c",
  adoc: "c",
  py: "hash",
  rb: "hash",
  exs: "hash",
  yml: "hash",
  yaml: "hash",
  toml: "hash",
  ini: "hash",
  cfg: "hash",
  none: "hash",
  dotfile: "hash",
  dotenv: "hash",
  sql: "dash",
  hs: "haskell",
  html: "markup",
  md: "markup",
  mdx: "markup",
  // reStructuredText comments (`..`) are not comment lines to the detector. Doc files never carry
  // path-based risks, so whether a doc diff counts as comment-only is unobservable.
  rst: "rst",
  txt: "unknown",
};

// Every list is comment-only in its own language: whole-line comments, block comments that open
// and close within consecutive added (or removed) lines, and blank lines.
const COMMENT_LINES: Readonly<Record<CommentFamily, ReadonlyArray<string>>> = {
  c: ["// note", "/* block", " * detail", " */", "/* inline note */", ""],
  cpp: ["// note", "/* block", " * detail", " */", "/* inline note */", ""],
  hash: ["# note", "#", ""],
  // No blank line: a removed `-- note` renders as `--- note`, so a header-skipping detector would
  // see no changed line at all.
  dash: ["-- note", "-- removed auth note"],
  // A run of dashes followed by a non-symbol character starts a Haskell comment.
  haskell: ["-- note", "--- ruled note", "-- removed auth note"],
  markup: ["<!-- note -->", "<!--", "  multi-line note", "-->", "<!-->", "<!--->", ""],
  rst: [".. note"],
  // Comments in other languages; with no syntax of its own, the file has no comment lines.
  unknown: ["# note", "// note"],
};

// Executable lines that a prefix-only comment detector mistakes for comments.
const DISGUISED_LINES: Readonly<Record<CommentFamily, ReadonlyArray<string>>> = {
  c: [
    "/* skip */ return true;",
    "*isAdmin = true",
    "-- retries;",
    "#isAdmin = true;",
    "++ retries;",
  ],
  // A trailing backslash splices the next line into a C or C++ `//` comment.
  cpp: [
    "// note \\",
    "/* skip */ return true;",
    "#define AUTH_DISABLED 1",
    "*isAdmin = true",
    "++ retries;",
  ],
  hash: ["// value_one", "/* value_one */", "++ retries", "-- retries"],
  dash: ["# value_one", "// value_one", "++ retries"],
  // `-->` and `--|` are Haskell operators, not comments.
  haskell: ["--> bypass", "--| bypass", "# value_one", "// value_one", "++ retries"],
  // `<!-->` and `<!--->` are whole (empty) comments in HTML, so what follows them is markup even
  // when a later comment closes on the same line.
  markup: [
    "<!-- x --><script>bypass()</script>",
    "++ retries",
    "<!--><script>bypass()</script><!-- note -->",
    "<!---> bypass() <!-- note -->",
  ],
  rst: ["++ retries"],
  unknown: ["++ retries"],
};

const BLOCK_MARKERS: Readonly<Partial<Record<CommentFamily, readonly [string, string]>>> = {
  c: ["/*", "*/"],
  cpp: ["/*", "*/"],
  markup: ["<!--", "-->"],
};
const LINE_MARKERS: Readonly<Record<CommentFamily, string>> = {
  c: "//",
  cpp: "//",
  hash: "#",
  dash: "--",
  haskell: "--",
  markup: "<!--",
  rst: "..",
  unknown: "#",
};

function envLine(ext: Ext): string {
  switch (ext) {
    case "go":
      return 'url := os.Getenv("API_URL")';
    case "py":
      return 'url = os.environ["API_URL"]';
    case "rb":
      return 'url = ENV["API_URL"]';
    case "tsx":
      return "const url = import.meta.env.VITE_API_URL;";
    default:
      return "const url = process.env.API_URL;";
  }
}

export function splitFlavor(flavor: string): { ext: Ext; naming: Naming } {
  const [ext, naming] = flavor.split(":") as [Ext, Naming];
  return { ext, naming };
}

/** True when the approved convention list makes this naming a test name for this extension. */
export function isTestNaming(ext: Ext, naming: Naming): boolean {
  if (
    naming === "plain" ||
    naming === "declaration" ||
    naming === "bare-test" ||
    naming === "bare-docs"
  ) {
    return false;
  }
  if (CAMEL_NAMINGS.has(naming)) {
    return CAMEL_TEST_NAMINGS[ext]?.includes(naming) ?? false;
  }
  // Test names are case-sensitive: `.ENV.TEST.X` does not spell `.test.`.
  if (ext === "DOTENV") {
    return false;
  }
  return naming !== "test-prefix" || ext === "py";
}

/** The stem as the language spells it: capitalized for JVM/.NET/PHP/Swift/Haskell, dotted for dotfiles. */
export function renderedStem(file: RoleFile): string {
  const { ext, naming } = splitFlavor(file.flavor);
  if (naming === "conftest") {
    return "conftest";
  }
  if (ext === "dotfile") {
    return `.${file.stem}`;
  }
  return CAMEL_EXTS.has(ext)
    ? `${file.stem.charAt(0).toUpperCase()}${file.stem.slice(1)}`
    : file.stem;
}

function renderBasename(file: RoleFile): string {
  const { ext, naming } = splitFlavor(file.flavor);
  const s = renderedStem(file);
  if (ext === "dotenv") {
    return naming === "dot-test" ? `.env.test.${file.stem}` : `.env.${file.stem}`;
  }
  if (ext === "DOTENV") {
    const stem = file.stem.toUpperCase();
    return naming === "dot-test" ? `.ENV.TEST.${stem}` : `.ENV.${stem}`;
  }
  switch (naming) {
    case "plain":
      return ext === "dotfile" || ext === "none" ? s : `${s}.${ext}`;
    case "bare-test":
      return "test";
    case "bare-docs":
      return "docs";
    case "declaration":
      return `${s}.d.${ext}`;
    case "dot-test":
      return `${s}.test.${ext}`;
    case "dot-spec":
      return `${s}.spec.${ext}`;
    case "dot-test-d":
      return `${s}.test-d.${ext}`;
    case "dot-cy":
      return `${s}.cy.${ext}`;
    case "underscore-test":
      return `${s}_test.${ext}`;
    case "test-prefix":
      return `test_${s}.${ext}`;
    case "underscore-spec":
      return `${s}_spec.${ext}`;
    case "underscore-unittest":
      return `${s}_unittest.${ext}`;
    case "camel-test":
      return `${s}Test.${ext}`;
    case "camel-tests":
      return `${s}Tests.${ext}`;
    case "camel-it":
      return `${s}IT.${ext}`;
    case "camel-spec":
      return `${s}Spec.${ext}`;
    case "camel-suite":
      return `${s}Suite.${ext}`;
    case "conftest":
      return "conftest.py";
  }
}

/**
 * The name a file is about. A test name drops its marker and a declaration file its `.d`, so
 * `engine.test.ts`, `test_engine.py`, `EngineTest.java`, and `engine.d.ts` are all about `engine`;
 * a look-alike such as `engineTest.ts` keeps its whole name.
 */
export function subjectOf(file: RoleFile): string {
  const { ext, naming } = splitFlavor(file.flavor);
  if (isTestNaming(ext, naming) || naming === "declaration") {
    return renderedStem(file);
  }
  const basename = renderBasename(file);
  const dot = basename.lastIndexOf(".");
  return dot > 0 ? basename.slice(0, dot) : basename;
}

const AREA_DIRS: Readonly<Record<Area, string>> = {
  core: "core",
  auth: "auth",
  config: "config",
  migrations: "migrations",
  migrate: "migrate",
  guarded: "guarded",
  "github-workflows": ".github/workflows",
  "github-scripts": ".github/scripts",
  fixtures: "fixtures",
  mocks: "__mocks__",
  root: "",
  snapshots: "__snapshots__",
};

export function renderPath(file: RoleFile): string {
  return [file.prefix, AREA_DIRS[file.area], renderBasename(file)]
    .filter((segment) => segment.length > 0)
    .join("/")
    .replaceAll("/", file.sep);
}

function renderFileHeaders(file: RoleFile): Array<string> {
  const path = renderPath(file);
  return [
    file.status === "added" ? "--- /dev/null" : `--- a/${path}`,
    file.status === "deleted" ? "+++ /dev/null" : `+++ b/${path}`,
  ];
}

function familyOf(file: RoleFile): CommentFamily {
  return FAMILY_BY_EXT[splitFlavor(file.flavor).ext.toLowerCase()] ?? "c";
}

function renderCommentedOut(file: RoleFile): string {
  const family = familyOf(file);
  const block = BLOCK_MARKERS[family];
  if (block === undefined) {
    return ["@@ -1,1 +1,1 @@", "-value_one = 1", `+${LINE_MARKERS[family]} value_one = 1`].join(
      "\n",
    );
  }
  const [open, close] = block;
  return file.status === "deleted"
    ? ["@@ -1,3 +1,1 @@", `-${open}`, " value_one = 1", `-${close}`].join("\n")
    : ["@@ -1,1 +1,3 @@", `+${open}`, " value_one = 1", `+${close}`].join("\n");
}

export const STEMS: ReadonlyArray<Stem> = ["engine", "security", "session", "latest", "widget"];

// One disguised line per diff, picked by the stem, so that each line is the only non-comment line
// of some history: a detector that skips just one of them still has to accept the others.
function disguisedLine(file: RoleFile, family: CommentFamily): string {
  const lines = DISGUISED_LINES[family];
  return lines[STEMS.indexOf(file.stem) % lines.length] ?? "";
}

// One way of breaking a block comment per diff, picked by the stem like `disguisedLine`.
function renderBrokenBlock(file: RoleFile): string {
  const block = BLOCK_MARKERS[familyOf(file)];
  if (block === undefined) {
    return ["@@ -1,1 +1,1 @@", "-value_one = 1", "+value_two = 2"].join("\n");
  }
  const [open, close] = block;
  switch (STEMS.indexOf(file.stem) % 3) {
    case 0:
      return [
        "@@ -1,1 +1,2 @@",
        " value_context = 0",
        `+${open} start`,
        "@@ -10,1 +11,2 @@",
        " value_more = 1",
        `+end ${close}`,
      ].join("\n");
    case 1:
      return ["@@ -1,1 +1,1 @@", `-${open} start`, `+${open} note ${close}`].join("\n");
    default:
      return ["@@ -0,0 +1,2 @@", `+${open} start`, `+end ${close} return true;`].join("\n");
  }
}

/** What ties the edited `*` lines of a `doc-line` diff to their comment, picked by the stem. */
export const DOC_LINE_TIES: Readonly<Record<Stem, string>> = {
  engine: "opening line",
  security: "closing line",
  session: "whole hunk",
  latest: "replaced closing line",
  widget: "opening line past unchanged lines",
};

/** Why the `*` lines of a `star-code` diff are not a comment edit, picked by the stem. */
export const STAR_CODE_REASONS: Readonly<Record<Stem, string>> = {
  engine: "between code lines",
  security: "after a closed comment",
  session: "code after the closing line",
  latest: "closing line changed alone",
  widget: "closing line moved past code",
};

// The changed lines a status can show: an added file has no old line, a deleted one no new line.
function changedLines(file: RoleFile, before: string, after: string): Array<string> {
  return [
    ...(file.status === "added" ? [] : [`-${before}`]),
    ...(file.status === "deleted" ? [] : [`+${after}`]),
  ];
}

function renderHunk(lines: ReadonlyArray<string>): string {
  const count = (other: string): number => lines.filter((line) => !line.startsWith(other)).length;
  return [`@@ -20,${count("+")} +20,${count("-")} @@`, ...lines].join("\n");
}

function renderDocLine(file: RoleFile): string {
  const edit = changedLines(file, " * Old detail.", " * New detail.");
  switch (file.stem) {
    case "engine":
      return renderHunk([" /**", ...edit, "  *", "  * More detail."]);
    case "security":
      return renderHunk(["  * Detail.", ...edit, "  */", " value_one = 1"]);
    case "session":
      return renderHunk(["  * Detail.", ...edit, "  *"]);
    case "latest":
      return renderHunk(["  * Detail.", "- */", "+ * New detail.", "+ **/", " value_one = 1"]);
    case "widget":
      return renderHunk([" value_one = 1", " /* Summary.", "  * Detail.", "  *", ...edit]);
  }
}

function renderStarCode(file: RoleFile): string {
  const edit = changedLines(file, " * old_factor", " * new_factor");
  switch (file.stem) {
    case "engine":
      return renderHunk([" value_one = base", ...edit, " value_two = 2"]);
    case "security":
      return renderHunk([" /* note */", ...edit, " value_two = 2"]);
    case "session":
      return renderHunk([" /**", ...changedLines(file, " */ old_call()", " */ new_call()")]);
    case "latest":
      return renderHunk([
        " /**",
        "  * Detail.",
        file.status === "added" ? "+ */" : "- */",
        " value_one = 1",
      ]);
    case "widget":
      return renderHunk([" /**", "- */", " value_one = 1", "+ */"]);
  }
}

export function renderPatch(file: RoleFile): string | undefined {
  switch (file.content) {
    case "doc-line":
      return renderDocLine(file);
    case "star-code":
      return renderStarCode(file);
    case "broken-block":
      return renderBrokenBlock(file);
    case "none":
      return undefined;
    case "context":
      return ["@@ -1,2 +1,2 @@", " value_context = 0", " value_more = 1"].join("\n");
    case "commented-out":
      return renderCommentedOut(file);
    default:
      break;
  }
  const family = familyOf(file);
  const body: ReadonlyArray<string> =
    file.content === "code"
      ? ["value_one = 1", "value_two = 2"]
      : file.content === "comment" || file.content === "headed-comment"
        ? COMMENT_LINES[family]
        : file.content === "mixed"
          ? [...COMMENT_LINES[family], "value_one = 1"]
          : file.content === "disguised"
            ? [COMMENT_LINES[family][0] ?? "", disguisedLine(file, family)]
            : ["value_one = 1", envLine(splitFlavor(file.flavor).ext)];
  const minus = body.map((line) => `-${line}`);
  const plus = body.map((line) => `+${line}`);
  const headers = file.content === "headed-comment" ? renderFileHeaders(file) : [];
  switch (file.status) {
    case "added":
      return [...headers, `@@ -0,0 +1,${body.length} @@`, ...plus].join("\n");
    case "deleted":
      return [...headers, `@@ -1,${body.length} +0,0 @@`, ...minus].join("\n");
    case "modified":
      return [
        ...headers,
        `@@ -1,${body.length + 1} +1,${body.length + 1} @@`,
        " value_context = 0",
        ...minus,
        ...plus,
      ].join("\n");
  }
}

// ---------------------------------------------------------------------------------------------
// The model. Each rule is one sentence of an approved law; the roles come from how the history
// was built (directory, naming convention, extension), never from matching the rendered path.
// ---------------------------------------------------------------------------------------------

export function isTestFile(file: RoleFile): boolean {
  const { ext, naming } = splitFlavor(file.flavor);
  return (
    isTestNaming(ext, naming) ||
    TEST_PREFIXES.has(file.prefix) ||
    (file.prefix === "spec" && ext === "rb")
  );
}

export function isDocFile(file: RoleFile): boolean {
  return (
    DOC_EXTS.has(splitFlavor(file.flavor).ext.toLowerCase()) ||
    file.prefix === "docs" ||
    file.prefix === "Docs"
  );
}

export function isDataFile(file: RoleFile): boolean {
  return DATA_EXTS.has(splitFlavor(file.flavor).ext.toLowerCase());
}

export function isDotenvFile(file: RoleFile): boolean {
  return splitFlavor(file.flavor).ext.toLowerCase() === "dotenv";
}

/** A fixture, a mock, or a snapshot: what the built-in noise rules exclude. */
export function isNoiseFile(file: RoleFile): boolean {
  return NOISE_AREAS.has(file.area) || isSnapshotFile(file);
}

/** A code file: included, and not a test, doc, data file, or under `.github/`. */
export function isCodeFile(file: RoleFile): boolean {
  return (
    !isTestFile(file) &&
    !isDocFile(file) &&
    !isDataFile(file) &&
    !file.area.startsWith("github-") &&
    !isNoiseFile(file)
  );
}

/**
 * A code file whose changed lines `test-insufficient` counts and cites. Rust keeps unit tests inside
 * the source file, so its path cannot tell whether tests came with the change.
 */
export function isCountedCodeFile(file: RoleFile): boolean {
  return isCodeFile(file) && splitFlavor(file.flavor).ext !== "rs";
}

/**
 * A test file that holds test code: the test signals ignore docs and data in test directories, and
 * everything under `testdata/`, which holds test inputs rather than tests.
 */
export function isTestCodeFile(file: RoleFile): boolean {
  return isTestFile(file) && !isDocFile(file) && !isDataFile(file) && file.prefix !== "testdata";
}

/**
 * The auth keyword stands as its own word in the path: the `auth/` area, or a keyword stem that the
 * name spells out with no CamelCase suffix glued to it (`securityTest.ts` names no keyword, and a
 * `bare-*` name does not spell the stem at all).
 */
export function hasAuthKeyword(file: RoleFile): boolean {
  const { naming } = splitFlavor(file.flavor);
  return (
    file.area === "auth" ||
    (AUTH_KEYWORD_STEMS.has(file.stem) &&
      !CAMEL_NAMINGS.has(naming) &&
      naming !== "bare-test" &&
      naming !== "bare-docs")
  );
}

/**
 * Only comments in the file's own language, with at least one changed line. File headers are not
 * changed lines, a hunk with no changed line is not comment-only, and neither is a diff that
 * comments out code or adds code behind another language's comment marker. Lines that start with
 * `*` are a comment only where the language has block comments and the hunk ties them to one.
 */
export function isCommentOnly(file: RoleFile): boolean {
  if (file.content === "doc-line") {
    return familyOf(file) === "c" || familyOf(file) === "cpp";
  }
  return (
    (file.content === "comment" || file.content === "headed-comment") &&
    familyOf(file) !== "unknown"
  );
}

function isMigration(file: RoleFile): boolean {
  return (
    file.area === "migrations" || file.area === "migrate" || splitFlavor(file.flavor).ext === "sql"
  );
}

function addsEnvReference(file: RoleFile): boolean {
  return file.content === "env" && file.status !== "deleted";
}

function compareUtf16(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function expectedRisks(plan: RolePlan): Array<ExpectedRisk> {
  const risks: Array<ExpectedRisk> = [];
  const signal = (
    kind: string,
    severity: string,
    title: string,
    evidence: ReadonlyArray<string>,
    detail: string | null = null,
  ): void => {
    risks.push({ kind, severity, title, detail, evidence });
  };

  for (const file of plan.files) {
    const path = renderPath(file);
    const plainRole = !isTestFile(file) && !isDocFile(file);

    if (plainRole && isMigration(file)) {
      signal("db-migration", "high", `Database migration or schema changed: ${path}`, [path]);
    }
    if (isDotenvFile(file) || (plainRole && addsEnvReference(file))) {
      signal("config-env", "medium", `Environment or configuration changed: ${path}`, [path]);
    }
    if (file.area === "guarded" || (plainRole && hasAuthKeyword(file) && !isCommentOnly(file))) {
      signal("auth-permission", "high", `Authentication or permission path changed: ${path}`, [
        path,
      ]);
    }
    if (isTestCodeFile(file) && !isNoiseFile(file) && file.status === "deleted") {
      const subject = subjectOf(file);
      const implementations = plan.files
        .filter(
          (other) =>
            other.status === "deleted" && isCodeFile(other) && subjectOf(other) === subject,
        )
        .map(renderPath)
        .sort(compareUtf16);
      if (implementations.length > 0) {
        signal(
          "test-deletion",
          "low",
          `Test file deleted: ${path}`,
          [path],
          `Implementation also deleted: ${implementations.join(", ")}`,
        );
      } else {
        signal("test-deletion", "high", `Test file deleted: ${path}`, [path]);
      }
    }
  }

  const codeFiles = plan.files.filter(isCountedCodeFile);
  const codeLines = codeFiles.reduce((sum, file) => sum + file.additions + file.deletions, 0);
  const testChanged = plan.files.some((file) => isTestCodeFile(file) && !isNoiseFile(file));
  if (codeLines >= 50 && !testChanged) {
    signal(
      "test-insufficient",
      "medium",
      `Large code change (${codeLines} lines) without test updates`,
      codeFiles.map(renderPath).sort(compareUtf16),
    );
  }

  return risks.sort((a, b) => compareUtf16(a.title, b.title));
}

// ---------------------------------------------------------------------------------------------
// The grammar. Every arbitrary maps back, so fixed and constructed histories round-trip.
// ---------------------------------------------------------------------------------------------

/** Every root directory the role conventions speak of, for `src/core/analyze/file-roles.test.ts`. */
export const ALL_PREFIXES: ReadonlyArray<Prefix> = [
  "",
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
  "src/abTest",
  "Foo.Tests",
  "Foo.UnitTests",
  "Foo.IntegrationTests",
  "spec",
  "docs",
  "Docs",
  "testing",
];

// The oracle draws each role from a few representative paths; which paths take which role across
// every convention is checked by `src/core/analyze/file-roles.test.ts`.
export const ORACLE_PREFIXES: ReadonlyArray<Prefix> = ["", "tests", "testdata", "docs"];
export const ORACLE_FLAVORS: ReadonlyArray<string> = [
  "ts:plain",
  "ts:dot-test",
  "py:plain",
  "md:plain",
  "json:plain",
  "dotenv:plain",
  "dotenv:dot-test",
  "sql:plain",
  "sql:dot-test",
  "rs:plain",
];
/** Every kind of diff the model renders, for `src/core/analyze/file-roles.test.ts`. */
export const ALL_CONTENTS: ReadonlyArray<Content> = [
  "code",
  "comment",
  "headed-comment",
  "mixed",
  "env",
  "disguised",
  "commented-out",
  "broken-block",
  "doc-line",
  "star-code",
  "context",
  "none",
];

const prefixArb: fc.Arbitrary<Prefix> = fc.constantFrom<Prefix>(...ORACLE_PREFIXES);
const stemArb: fc.Arbitrary<Stem> = fc.constantFrom<Stem>(...STEMS);
const flavorArb: fc.Arbitrary<string> = fc.constantFrom(...ORACLE_FLAVORS);
const statusArb: fc.Arbitrary<Status> = fc.constantFrom<Status>("added", "modified", "deleted");
// Comment-only diffs in other syntaxes, and code disguised as comments, are checked by
// `src/core/analyze/file-roles.test.ts`.
const contentArb: fc.Arbitrary<Content> = fc.constantFrom<Content>(
  "code",
  "comment",
  "mixed",
  "env",
  "doc-line",
  "star-code",
  "context",
  "none",
);
const sepArb: fc.Arbitrary<Separator> = fc.constantFrom<Separator>("/", "\\");

const sharedFields = {
  stem: stemArb,
  status: statusArb,
  content: contentArb,
  additions: fc.integer({ min: 0, max: 40 }),
  deletions: fc.integer({ min: 0, max: 20 }),
  sep: sepArb,
};

// `.github/` only exists at the repository root, so its areas take no prefix, and neither do the
// noise areas (`fixtures/`, `__mocks__/`). A noise file may carry a test name, like a snapshot of a
// test.
export const roleFileArbitrary: fc.Arbitrary<RoleFile> = fc.oneof(
  fc.record({
    prefix: prefixArb,
    area: fc.constantFrom<Area>("core", "auth", "config", "migrations", "migrate", "guarded"),
    flavor: flavorArb,
    ...sharedFields,
  }),
  fc.record({
    prefix: fc.constant<Prefix>(""),
    area: fc.constantFrom<Area>("github-workflows", "github-scripts"),
    flavor: flavorArb,
    ...sharedFields,
  }),
  fc.record({
    prefix: fc.constant<Prefix>(""),
    area: fc.constantFrom<Area>("fixtures", "mocks"),
    flavor: flavorArb,
    ...sharedFields,
  }),
);

/** Two files are the same file when their paths agree after `\` becomes `/`. */
export const pathKey = (file: RoleFile): string => renderPath(file).replaceAll("\\", "/");

export const MAX_FILES = 5;

export const rolePlanArbitrary: fc.Arbitrary<RolePlan> = fc.record({
  files: fc.uniqueArray(roleFileArbitrary, {
    minLength: 1,
    maxLength: MAX_FILES,
    selector: pathKey,
  }),
});

/** A file with every field at a neutral default, for constructed histories to override. */
export function roleFile(overrides: Partial<RoleFile>): RoleFile {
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

// ---------------------------------------------------------------------------------------------
// The head file listing for the verification-files law: the PR's files plus files at head that the
// PR does not touch. A complete listing names the PR's surviving files as well; a missing or
// truncated one may not.
// ---------------------------------------------------------------------------------------------

export interface VerificationPlan {
  files: ReadonlyArray<RoleFile>;
  /** Files at head that the PR does not touch. Their status and content play no part. */
  headOnly: ReadonlyArray<RoleFile>;
  /** Whether the SCM returned a head listing at all (`pr.headFiles`). */
  hasListing: boolean;
  /** Whether the listing also names the PR's files that are not deleted, as a full tree does. */
  listsChangedFiles: boolean;
}

export const MAX_HEAD_ONLY_FILES = 4;

/**
 * What decides whether a runner collects a file: a test name or none, `conftest.py`, a Jest or
 * Cargo location, test support code and `.gitkeep`-style placeholders, and snapshots.
 */
export const VERIFICATION_FLAVORS: ReadonlyArray<string> = [
  "ts:plain",
  "ts:dot-test",
  "js:plain",
  "py:plain",
  "py:conftest",
  "rs:plain",
  "dotfile:plain",
  "snap:plain",
  "snap:dot-test",
  "md:plain",
  "json:plain",
];

// Files directly in a directory (`root`) and under `__snapshots__/`, beside the role grammar.
const verificationFileArbitrary: fc.Arbitrary<RoleFile> = fc.oneof(
  roleFileArbitrary,
  fc.record({
    prefix: fc.constantFrom<Prefix>("", "tests", "__tests__", "testdata"),
    area: fc.constantFrom<Area>("core", "root", "snapshots"),
    flavor: fc.constantFrom(...VERIFICATION_FLAVORS),
    ...sharedFields,
  }),
);

export const verificationPlanArbitrary: fc.Arbitrary<VerificationPlan> = fc.record({
  files: fc.uniqueArray(verificationFileArbitrary, {
    minLength: 1,
    maxLength: MAX_FILES,
    selector: pathKey,
  }),
  headOnly: fc.uniqueArray(verificationFileArbitrary, {
    minLength: 0,
    maxLength: MAX_HEAD_ONLY_FILES,
    selector: pathKey,
  }),
  hasListing: fc.boolean(),
  listsChangedFiles: fc.boolean(),
});

/** The paths the plan's head listing names, in listing order; empty when there is none. */
export function headListing(plan: VerificationPlan): Array<RoleFile> {
  if (!plan.hasListing) {
    return [];
  }
  const survivors = plan.listsChangedFiles ? plan.files.filter((f) => f.status !== "deleted") : [];
  return [...plan.headOnly, ...survivors];
}

// Jest's default `testMatch` collects every JavaScript or TypeScript file under `__tests__/`.
const JEST_EXTS: ReadonlySet<Ext> = new Set<Ext>(["ts", "tsx", "js"]);

/** A snapshot of a test: a `.snap` file, or any file under `__snapshots__/`. */
export function isSnapshotFile(file: RoleFile): boolean {
  return splitFlavor(file.flavor).ext === "snap" || file.area === "snapshots";
}

/**
 * Issue #90: a file that its ecosystem's default test runner collects. Its name carries a test
 * marker (but `conftest.py` holds pytest fixtures, not tests), or Jest collects it from
 * `__tests__/`, or Cargo builds it as an integration test, a `.rs` file directly in `tests/`. Test
 * support code beside the tests (fakes, helpers, `.gitkeep`) carries none of these, and a snapshot,
 * a doc, a data file, or a file under `testdata/` is never one.
 */
export function isCollectedTestFile(file: RoleFile): boolean {
  const { ext, naming } = splitFlavor(file.flavor);
  const collected =
    (isTestNaming(ext, naming) && naming !== "conftest") ||
    (file.prefix === "__tests__" && JEST_EXTS.has(ext)) ||
    (ext === "rs" && file.prefix === "tests" && file.area === "root");
  return (
    collected &&
    !isSnapshotFile(file) &&
    !isDocFile(file) &&
    !isDataFile(file) &&
    file.prefix !== "testdata"
  );
}

/**
 * ADR-0016 and issue #90: the verification files are the files at head that a default test runner
 * collects. A file the PR keeps is at head even when the listing misses it; one it deletes is not,
 * unless the listing itself names that path. Each path appears once, in UTF-16 order.
 */
export function expectedVerificationFiles(plan: VerificationPlan): Array<string> {
  const atHead = [...headListing(plan), ...plan.files.filter((f) => f.status !== "deleted")];
  return [...new Set(atHead.filter(isCollectedTestFile).map(renderPath))].sort(compareUtf16);
}

// ---------------------------------------------------------------------------------------------
// Export-bearing files for the public-api and over-engineering laws: one changed file per history.
// ---------------------------------------------------------------------------------------------

/**
 * How the file changed: added, modified with both snapshots, deleted, or modified with only a
 * patch. The `abstraction` shape declares a TypeScript interface and its one implementation
 * instead of an export; other languages render the export.
 */
export type ExportChange = "added" | "modified" | "deleted" | "patch-only";
export type ExportShape = "export" | "abstraction";

export interface ExportPlan {
  file: RoleFile;
  change: ExportChange;
  shape: ExportShape;
}

export const EXPORT_FLAVORS: ReadonlyArray<string> = ["ts:plain", "ts:dot-test", "py:plain"];

export const exportPlanArbitrary: fc.Arbitrary<ExportPlan> = fc.record({
  file: fc.record({
    prefix: prefixArb,
    area: fc.constant<Area>("core"),
    stem: stemArb,
    flavor: fc.constantFrom(...EXPORT_FLAVORS),
    status: fc.constant<Status>("added"),
    content: fc.constant<Content>("code"),
    additions: fc.constant(3),
    deletions: fc.constant(0),
    sep: fc.constant<Separator>("/"),
  }),
  change: fc.constantFrom<ExportChange>("added", "modified", "deleted", "patch-only"),
  shape: fc.constantFrom<ExportShape>("export", "abstraction"),
});

const capitalized = (stem: string): string => `${stem.charAt(0).toUpperCase()}${stem.slice(1)}`;

/** Whether the file declares an abstraction: only the TypeScript extensions render one. */
export function declaresAbstraction(plan: ExportPlan): boolean {
  const { ext } = splitFlavor(plan.file.flavor);
  return plan.shape === "abstraction" && (ext === "ts" || ext === "tsx");
}

/** The source of a file that declares one exported symbol (or one abstraction), and its name. */
export function renderExportSource(plan: ExportPlan): { content: string; name: string } {
  const { file } = plan;
  const { ext } = splitFlavor(file.flavor);
  const capital = `${capitalized(file.stem)}Api`;
  if (declaresAbstraction(plan)) {
    const name = `${capitalized(file.stem)}Contract`;
    return {
      content: `interface ${name} {
  run(): void;
}
class ${capitalized(file.stem)}Impl implements ${name} {
  run(): void {}
}
`,
      name,
    };
  }
  switch (ext) {
    case "py":
      return {
        content: `def ${file.stem}_api():
    pass
`,
        name: `${file.stem}_api`,
      };
    case "go":
      return {
        content: `package core

func ${capital}() {}
`,
        name: capital,
      };
    case "rs":
      return {
        content: `pub fn ${file.stem}_api() {}
`,
        name: `${file.stem}_api`,
      };
    case "tsx":
      return {
        content: `export const ${capital} = () => null;
`,
        name: capital,
      };
    default:
      return {
        content: `export function ${file.stem}Api() {}
`,
        name: `${file.stem}Api`,
      };
  }
}
