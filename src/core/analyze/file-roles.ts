import { matchGlob } from "./glob.js";

const TEST_PATH_PATTERNS: ReadonlyArray<string> = [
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
  "conftest.py",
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
  // Test directories. `Tests/` is listed apart from `tests/` because globs are case-sensitive.
  "**/tests/**",
  "**/test/**",
  "**/Tests/**",
  "**/__tests__/**",
  "**/e2e/**",
  "**/testdata/**",
  "**/integration_test/**",
  "**/test_driver/**",
  "**/src/*Test/**",
  "**/*.Tests/**",
  "**/*.UnitTests/**",
  "**/*.IntegrationTests/**",
  // RSpec only: other ecosystems keep API specifications such as `api/spec/openapi.yaml` in `spec/`.
  "**/spec/**/*.rb",
];

const DOC_PATH_PATTERNS: ReadonlyArray<string> = ["*.md", "*.mdx", "*.rst", "*.adoc", "**/docs/**"];

const DATA_PATH_PATTERNS: ReadonlyArray<string> = [
  "*.yml",
  "*.yaml",
  "*.json",
  "*.toml",
  "*.ini",
  "*.cfg",
  ".github/**",
];

const TEST_SUBJECT_MARKER_PATTERN =
  /^test_|(?:\.test|\.spec|\.test-d|\.cy|_test|_spec|_unittest|Tests?|IT|Spec|Suite)$/;

export const COMMENT_LINE_PATTERN = /^\s*(?:\/\/|#|\/\*|\*|--|<!--)/;

function matchesAny(filePath: string, patterns: ReadonlyArray<string>): boolean {
  return patterns.some((pattern) => matchGlob(filePath, pattern));
}

export function isTestPath(filePath: string): boolean {
  return matchesAny(filePath, TEST_PATH_PATTERNS);
}

export function isDocPath(filePath: string): boolean {
  return matchesAny(filePath, DOC_PATH_PATTERNS);
}

/** Code that a test is expected to accompany: not a test, a doc, CI metadata, or a data file. */
export function isCodePath(filePath: string): boolean {
  return !isTestPath(filePath) && !isDocPath(filePath) && !matchesAny(filePath, DATA_PATH_PATTERNS);
}

/** The name a file is about: its base name without the extension and, for tests, the test marker. */
export function fileSubject(filePath: string): string {
  const baseName = filePath.slice(filePath.lastIndexOf("/") + 1);
  const dot = baseName.lastIndexOf(".");
  const stem = dot > 0 ? baseName.slice(0, dot) : baseName;
  return isTestPath(filePath) ? stem.replace(TEST_SUBJECT_MARKER_PATTERN, "") : stem;
}

/** True when the patch changes at least one line and every changed line is blank or a comment. */
export function isCommentOnlyPatch(patch: string | undefined): boolean {
  if (patch === undefined) {
    return false;
  }
  let changed = 0;
  for (const line of patch.split(/\r?\n/)) {
    if (line.startsWith("+++ ") || line.startsWith("--- ")) {
      continue;
    }
    if (!line.startsWith("+") && !line.startsWith("-")) {
      continue;
    }
    const content = line.slice(1);
    if (content.trim().length > 0 && !COMMENT_LINE_PATTERN.test(content)) {
      return false;
    }
    changed += 1;
  }
  return changed > 0;
}
