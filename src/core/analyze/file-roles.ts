import { createGlobMatcher } from "./glob.js";

// Names that mark a test file wherever it lives. `conftest.py` is listed apart: it holds pytest
// fixtures, so it is test code but no runner collects it as a test.
const TEST_NAME_PATTERNS: ReadonlyArray<string> = [
  // JavaScript / TypeScript, including Vitest type tests and Cypress
  "*.test.*",
  "*.spec.*",
  "*.test-d.*",
  "*.cy.*",
  // Go, Python, Ruby, Elixir, Dart, C/C++, and Chromium-style unit tests
  "*_test.*",
  "*_spec.*",
  "*_unittest.*",
  "test_*.py",
  // JVM, .NET, PHP, Swift, Haskell. The CamelCase suffixes stay scoped to these extensions because
  // names such as `AbTest.ts` are production code in JavaScript projects.
  "*Test.java",
  "*Tests.java",
  "*IT.java",
  "*Test.kt",
  "*Tests.kt",
  "*Spec.kt",
  "*Spec.scala",
  "*Suite.scala",
  "*Spec.groovy",
  "*Test.groovy",
  "*Test.cs",
  "*Tests.cs",
  "*Test.php",
  "*Tests.swift",
  "*Spec.hs",
];

const TEST_PATH_PATTERNS: ReadonlyArray<string> = [
  ...TEST_NAME_PATTERNS,
  "conftest.py",
  // Test directories. `Tests/` is listed apart from `tests/` because globs are case-sensitive.
  "**/tests/**",
  "**/test/**",
  "**/Tests/**",
  "**/__tests__/**",
  "**/e2e/**",
  "**/testdata/**",
  "**/integration_test/**",
  "**/test_driver/**",
  // Gradle and Kotlin Multiplatform test source sets, named one by one: `src/*Test/` would also
  // take production directories such as `src/abTest/`.
  "**/src/androidTest/**",
  "**/src/androidUnitTest/**",
  "**/src/androidInstrumentedTest/**",
  "**/src/commonTest/**",
  "**/src/jvmTest/**",
  "**/src/jsTest/**",
  "**/src/iosTest/**",
  "**/src/nativeTest/**",
  "**/src/unitTest/**",
  "**/src/integrationTest/**",
  "**/src/functionalTest/**",
  "**/*.Tests/**",
  "**/*.UnitTests/**",
  "**/*.IntegrationTests/**",
  // RSpec only: other ecosystems keep API specifications such as `api/spec/openapi.yaml` in `spec/`.
  "**/spec/**/*.rb",
];

const DOC_PATH_PATTERNS: ReadonlyArray<string> = ["*.md", "*.mdx", "*.rst", "*.adoc", "**/docs/**"];

const DOTENV_PATH_PATTERNS: ReadonlyArray<string> = [".env", ".env.*"];

const DATA_PATH_PATTERNS: ReadonlyArray<string> = [
  "*.yml",
  "*.yaml",
  "*.json",
  "*.toml",
  "*.ini",
  "*.cfg",
  ...DOTENV_PATH_PATTERNS,
];

const CI_METADATA_PATH_PATTERNS: ReadonlyArray<string> = [".github/**"];

/** The built-in snapshot rule: snapshot files are noise, but their churn is a verification change. */
export const SNAPSHOT_PATH_PATTERNS: ReadonlyArray<string> = ["*.snap", "**/__snapshots__/**"];

// What each ecosystem's default test runner collects besides test-named files: Jest's `testMatch`
// takes any script under `__tests__/`, and Cargo builds each `.rs` file directly in `tests/` as an
// integration test. A fake or helper in a test directory matches none of these.
const COLLECTED_TEST_PATTERNS: ReadonlyArray<string> = [
  ...TEST_NAME_PATTERNS,
  ...["js", "jsx", "mjs", "cjs", "ts", "tsx", "mts", "cts"].map(
    (ext) => `**/__tests__/**/*.${ext}`,
  ),
  "**/tests/*.rs",
];

// Go's `testdata/` (and its look-alikes elsewhere) holds test inputs, not tests.
const TEST_INPUT_PATH_PATTERNS: ReadonlyArray<string> = ["**/testdata/**"];

const TEST_MARKER_SUFFIX = /(?:\.test|\.spec|\.test-d|\.cy|_test|_spec|_unittest)$/;
// Each language strips only the CamelCase suffixes its convention lists above, so a look-alike such
// as `tests/RequestSpec.java` keeps its whole name.
const CAMEL_TEST_MARKER_SUFFIXES: ReadonlyMap<string, RegExp> = new Map([
  ["java", /(?:Tests?|IT)$/],
  ["kt", /(?:Tests?|Spec)$/],
  ["scala", /(?:Spec|Suite)$/],
  ["groovy", /(?:Spec|Test)$/],
  ["cs", /Tests?$/],
  ["php", /Test$/],
  ["swift", /Tests$/],
  ["hs", /Spec$/],
]);
const DECLARATION_STEM = /^(.+)\.d$/;
const DECLARATION_EXTENSIONS: ReadonlySet<string> = new Set(["ts", "mts", "cts"]);

/** Generated-code markers sit in comment lines of any common syntax. */
export const COMMENT_LINE_PATTERN = /^\s*(?:\/\/|#|\/\*|\*|--|<!--)/;

export const isTestPath = createGlobMatcher(TEST_PATH_PATTERNS);

export const isDocPath = createGlobMatcher(DOC_PATH_PATTERNS, { ignoreCase: true });

export const isDotenvPath = createGlobMatcher(DOTENV_PATH_PATTERNS, { ignoreCase: true });

const isDataPath = createGlobMatcher(DATA_PATH_PATTERNS, { ignoreCase: true });

const isCiMetadataPath = createGlobMatcher(CI_METADATA_PATH_PATTERNS);

const isTestInputPath = createGlobMatcher(TEST_INPUT_PATH_PATTERNS);

const isCollectedTest = createGlobMatcher(COLLECTED_TEST_PATTERNS);

export const isSnapshotPath = createGlobMatcher(SNAPSHOT_PATH_PATTERNS);

/** Code that a test is expected to accompany: not a test, a doc, CI metadata, or a data file. */
export function isCodePath(filePath: string): boolean {
  return (
    !isTestPath(filePath) &&
    !isDocPath(filePath) &&
    !isDataPath(filePath) &&
    !isCiMetadataPath(filePath)
  );
}

/**
 * A test file that holds test code, not a doc, a data file, or a test input under `testdata/`. A
 * test of CI scripts under `.github/` is still test code.
 */
export function isTestCodePath(filePath: string): boolean {
  return (
    isTestPath(filePath) &&
    !isDocPath(filePath) &&
    !isDataPath(filePath) &&
    !isTestInputPath(filePath)
  );
}

/**
 * A file that its ecosystem's default test runner collects, and so evidence that a behavior is
 * verified: never a snapshot, a doc, a data file, or a test input.
 */
export function isCollectedTestPath(filePath: string): boolean {
  return (
    isCollectedTest(filePath) &&
    !isSnapshotPath(filePath) &&
    !isDocPath(filePath) &&
    !isDataPath(filePath) &&
    !isTestInputPath(filePath)
  );
}

function splitFileName(filePath: string): { baseName: string; stem: string; extension: string } {
  const normalized = filePath.replaceAll("\\", "/");
  const baseName = normalized.slice(normalized.lastIndexOf("/") + 1);
  const dot = baseName.lastIndexOf(".");
  return dot > 0
    ? { baseName, stem: baseName.slice(0, dot), extension: baseName.slice(dot + 1).toLowerCase() }
    : { baseName, stem: baseName, extension: "" };
}

/**
 * The name a file is about: its base name without the extension, a TypeScript declaration's `.d`,
 * and, for tests, the marker its language's convention adds.
 */
export function fileSubject(filePath: string): string {
  const { stem: rawStem, extension } = splitFileName(filePath);
  const stem = DECLARATION_EXTENSIONS.has(extension)
    ? rawStem.replace(DECLARATION_STEM, "$1")
    : rawStem;
  if (!isTestPath(filePath)) {
    return stem;
  }
  if (extension === "py" && stem.startsWith("test_")) {
    return stem.slice("test_".length);
  }
  const subject = stem.replace(TEST_MARKER_SUFFIX, "");
  const camelMarker = CAMEL_TEST_MARKER_SUFFIXES.get(extension);
  return subject !== stem || camelMarker === undefined ? subject : stem.replace(camelMarker, "");
}

interface CommentSyntax {
  lineComment?: RegExp;
  block?: readonly [open: string, close: string];
  /** A block comment that closes where it opens, such as HTML's `<!-->`. */
  emptyBlock?: RegExp;
}

const C_STYLE: CommentSyntax = { lineComment: /^\/\//, block: ["/*", "*/"] };
// The C preprocessor splices a line ending in `\` into the next one, comment or not.
const C_PREPROCESSED_STYLE: CommentSyntax = { lineComment: /^\/\/(?!.*\\$)/, block: ["/*", "*/"] };
const HASH_STYLE: CommentSyntax = { lineComment: /^#/ };
const DASH_STYLE: CommentSyntax = { lineComment: /^--/ };
// In Haskell, dashes followed by a symbol character (`-->`, `--|`) form an operator.
const HASKELL_STYLE: CommentSyntax = { lineComment: /^--+(?![-!#$%&*+./<=>?@\\^|~:])/ };
const MARKUP_STYLE: CommentSyntax = { block: ["<!--", "-->"], emptyBlock: /^<!---?>/ };

const C_STYLE_EXTENSIONS: ReadonlySet<string> = new Set([
  ...["ts", "tsx", "mts", "cts", "js", "jsx", "mjs", "cjs", "go", "rs", "java", "kt", "kts"],
  ...["scala", "groovy", "gradle", "cs", "php", "swift", "dart", "json", "jsonc", "json5"],
  ...["css", "scss", "less", "proto", "zig"],
]);
const C_PREPROCESSED_EXTENSIONS: ReadonlySet<string> = new Set([
  ...["c", "h", "cc", "cpp", "cxx", "hh", "hpp", "m", "mm"],
]);
const HASH_STYLE_EXTENSIONS: ReadonlySet<string> = new Set([
  ...["py", "pyi", "rb", "rake", "sh", "bash", "zsh", "fish", "ps1", "pl", "pm", "r", "ex"],
  ...["exs", "yml", "yaml", "toml", "ini", "cfg", "conf", "properties", "tf", "cmake", "mk"],
  ...["nix", "jl", "coffee"],
]);
const DASH_STYLE_EXTENSIONS: ReadonlySet<string> = new Set(["sql", "lua", "elm"]);
const MARKUP_STYLE_EXTENSIONS: ReadonlySet<string> = new Set([
  ...["html", "htm", "xml", "svg", "vue", "svelte", "md", "mdx"],
]);

// Extensionless names (`Dockerfile`, `.gitignore`) and `.env` files are shell-style configuration.
// An unknown extension has no syntax, so no diff to it counts as comment-only.
function commentSyntaxOf(filePath: string): CommentSyntax | undefined {
  const { extension } = splitFileName(filePath);
  if (extension === "" || isDotenvPath(filePath) || HASH_STYLE_EXTENSIONS.has(extension)) {
    return HASH_STYLE;
  }
  if (C_STYLE_EXTENSIONS.has(extension)) {
    return C_STYLE;
  }
  if (C_PREPROCESSED_EXTENSIONS.has(extension)) {
    return C_PREPROCESSED_STYLE;
  }
  if (DASH_STYLE_EXTENSIONS.has(extension)) {
    return DASH_STYLE;
  }
  if (extension === "hs") {
    return HASKELL_STYLE;
  }
  return MARKUP_STYLE_EXTENSIONS.has(extension) ? MARKUP_STYLE : undefined;
}

/**
 * True when the language keeps unit tests inside the source file (Rust's `#[cfg(test)]`), so a
 * change to the file may carry its own tests and its path cannot tell.
 */
export function mayHoldInlineTests(filePath: string): boolean {
  return splitFileName(filePath).extension === "rs";
}

interface HunkLine {
  /** `+`, `-`, or anything else for an unchanged line. */
  readonly sign: string;
  readonly content: string;
}

// `---`/`+++` lines are file headers only before the first hunk, so they never reach a hunk here.
function readHunks(patch: string): Array<Array<HunkLine>> {
  const hunks: Array<Array<HunkLine>> = [];
  for (const line of patch.replace(/\r?\n$/, "").split(/\r?\n/)) {
    if (line.startsWith("@@")) {
      hunks.push([]);
    } else if (!line.startsWith("\\")) {
      hunks.at(-1)?.push({ sign: line.charAt(0), content: line.slice(1).trim() });
    }
  }
  return hunks;
}

const isChanged = ({ sign }: HunkLine): boolean => sign === "+" || sign === "-";

// `*ptr = x` and `*isAdmin = true` are code, so a star needs a space, a slash, or nothing after it.
const STAR_LINE_PATTERN = /^\*+(?:\s|\/|$)/;

// A run of `*` lines leaves the comment's extent alone when both sides of the diff close it, or
// neither does, with no line after the close and no changed code behind it.
function isStarRunInsideComment(run: ReadonlyArray<HunkLine>, reachesOpening: boolean): boolean {
  let oldClosed = false;
  let newClosed = false;
  for (const line of run) {
    const inOld = line.sign !== "+";
    const inNew = line.sign !== "-";
    if ((inOld && oldClosed) || (inNew && newClosed)) {
      return false;
    }
    const end = line.content.indexOf("*/");
    if (end === -1) {
      continue;
    }
    if (isChanged(line) && line.content.length > end + 2) {
      return false;
    }
    oldClosed ||= inOld;
    newClosed ||= inNew;
  }
  return oldClosed === newClosed && (reachesOpening || newClosed);
}

/**
 * The `*` lines of block comments that the hunk shows only in part. A `*` line can also continue a
 * multiplication, so a run of them counts only when it reaches the unchanged line that opens the
 * comment, reaches the line that closes it, or fills the whole hunk.
 */
function findStarCommentLines(hunk: ReadonlyArray<HunkLine>): ReadonlySet<HunkLine> {
  const found = new Set<HunkLine>();
  let start = 0;
  while (start < hunk.length) {
    let end = start;
    while (end < hunk.length && STAR_LINE_PATTERN.test((hunk[end] as HunkLine).content)) {
      end += 1;
    }
    const run = hunk.slice(start, end);
    const before = hunk[start - 1];
    const reachesOpening =
      before === undefined
        ? end === hunk.length
        : !isChanged(before) &&
          before.content.startsWith("/*") &&
          !before.content.includes("*/", 2);
    if (isStarRunInsideComment(run, reachesOpening)) {
      for (const line of run) {
        found.add(line);
      }
    }
    start = end + 1;
  }
  return found;
}

function isCommentOnlyHunk(hunk: ReadonlyArray<HunkLine>, syntax: CommentSyntax): boolean {
  const starCommentLines =
    syntax.block?.[0] === "/*" ? findStarCommentLines(hunk) : new Set<HunkLine>();
  let openBlock: { sign: string; close: string } | undefined;
  for (const line of hunk) {
    const { sign, content } = line;
    if (openBlock !== undefined) {
      if (sign !== openBlock.sign) {
        return false;
      }
      const end = content.indexOf(openBlock.close);
      if (end !== -1) {
        if (content.slice(end + openBlock.close.length).trim().length > 0) {
          return false;
        }
        openBlock = undefined;
      }
      continue;
    }
    if (
      !isChanged(line) ||
      content.length === 0 ||
      syntax.lineComment?.test(content) === true ||
      starCommentLines.has(line)
    ) {
      continue;
    }
    const empty = syntax.emptyBlock?.exec(content);
    if (empty) {
      if (content.slice(empty[0].length).trim().length > 0) {
        return false;
      }
      continue;
    }
    if (syntax.block === undefined || !content.startsWith(syntax.block[0])) {
      return false;
    }
    const [open, close] = syntax.block;
    const end = content.indexOf(close, open.length);
    if (end === -1) {
      openBlock = { sign, close };
    } else if (content.slice(end + close.length).trim().length > 0) {
      return false;
    }
  }
  return openBlock === undefined;
}

/**
 * True when the patch changes at least one line inside a hunk and every changed line is blank or a
 * whole comment in the file's own syntax. A block comment counts when it opens and closes within
 * consecutive changed lines of one sign with nothing after its close, so wrapping unchanged code in
 * comment markers (or unwrapping it) is not comment-only. Lines of a block comment the hunk shows
 * only in part count when they start with `*` and the hunk ties them to that comment.
 */
export function isCommentOnlyPatch(filePath: string, patch: string | undefined): boolean {
  const syntax = commentSyntaxOf(filePath);
  if (patch === undefined || syntax === undefined) {
    return false;
  }
  const hunks = readHunks(patch);
  return (
    hunks.some((hunk) => hunk.some(isChanged)) &&
    hunks.every((hunk) => isCommentOnlyHunk(hunk, syntax))
  );
}
