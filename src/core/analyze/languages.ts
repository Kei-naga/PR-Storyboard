/** How a manifest lists its dependencies: a format of its own, or one dependency per matching line. */
export type ManifestReader = "package-json" | "cargo" | RegExp;

export type CommentStyle = "c" | "c-preprocessed" | "hash" | "haskell";

export type Grammar = "typescript" | "tsx" | "javascript" | "python" | "go";

export interface Manifest {
  readonly path: string;
  /** Left out where the analysis knows the manifest by name but cannot read its dependencies. */
  readonly reader?: ManifestReader;
}

/**
 * Everything the analysis knows about one language (ADR-0026). A list left out, or a
 * manifest without a reader, means the analysis cannot judge that item there, so its silence says
 * nothing.
 *
 * Patterns are matched whatever the file's language: a marker listed for Go also counts in a Lua
 * test. A name glob that ends in `.*` likewise holds for every language.
 */
export interface LanguageDefinition {
  readonly name: string;
  /** Lower case, without the dot. */
  readonly extensions: ReadonlyArray<string>;
  /** The extensions whose unchanged files are read from the repository; all of them by default. */
  readonly repositoryExtensions?: ReadonlyArray<string>;
  /** The tree-sitter grammar of each extension; the others are read by the regex fallback. */
  readonly grammars?: Readonly<Record<string, Grammar>>;
  readonly comments: CommentStyle;
  /**
   * Names that mark a test file wherever it lives. A CamelCase suffix stays scoped to its extension:
   * `AbTest.ts` is production code in a JavaScript project.
   */
  readonly testNames: ReadonlyArray<string>;
  /** Other places that hold test code, whether or not a runner collects it. */
  readonly testPaths?: ReadonlyArray<string>;
  /** What the default test runner collects besides `testNames`. */
  readonly collectedTests?: ReadonlyArray<string>;
  /** Unit tests live inside the source file, so a path cannot show them. */
  readonly inlineTests?: true;
  readonly disablingMarkers?: ReadonlyArray<RegExp>;
  readonly assertions?: ReadonlyArray<RegExp>;
  /** What a comment that silences a checker starts with, after its opener. */
  readonly suppressionDirectives?: ReadonlyArray<RegExp>;
  readonly suppressionAttributes?: ReadonlyArray<RegExp>;
  readonly manifests?: ReadonlyArray<Manifest>;
  readonly lockfiles?: ReadonlyArray<string>;
  readonly generatedMocks?: ReadonlyArray<string>;
  /** Names that code generators give their output. */
  readonly generatedPaths?: ReadonlyArray<string>;
  readonly envAccess?: ReadonlyArray<RegExp>;
}

const EXPECT = /\bexpect\s*\(/;
const SHOULD = /\.should\b/;
// `assert` alone, called, through a method (`assert.strictEqual(`), or as a prefix of a CamelCase
// or snake-case assertion such as `assertEquals(` and `assert_eq!(`; `assertion_count` is a name.
// Declaring `assert` (`import assert from`, `assert := assert.New(t)`) checks nothing.
const ASSERT =
  /\bassert(?:\s(?!\s*(?:[=:}]|(?:from|as)\b|$))|\(|!\s*\(|\.(?!New\b)\w+\s*\(|[A-Z_]\w*!?\s*\()/;
const JUNIT_DISABLED = /@(?:Disabled|Ignore)\b/;

export const LANGUAGES: ReadonlyArray<LanguageDefinition> = [
  {
    name: "TypeScript / JavaScript",
    extensions: ["ts", "mts", "cts", "tsx", "js", "mjs", "cjs", "jsx"],
    grammars: {
      ts: "typescript",
      mts: "typescript",
      cts: "typescript",
      tsx: "tsx",
      js: "javascript",
      mjs: "javascript",
      cjs: "javascript",
      jsx: "javascript",
    },
    comments: "c",
    // Including Vitest type tests and Cypress.
    testNames: ["*.test.*", "*.spec.*", "*.test-d.*", "*.cy.*"],
    testPaths: ["**/__tests__/**"],
    // Jest's `testMatch` takes any script under `__tests__/`.
    collectedTests: ["js", "jsx", "mjs", "cjs", "ts", "tsx", "mts", "cts"].map(
      (ext) => `**/__tests__/**/*.${ext}`,
    ),
    disablingMarkers: [
      /\b(?:it|test|describe|suite|bench)\.(?:skip|only|fails|todo)\b/,
      // Jasmine-style `fit(` and `xit(` are free functions; `model.fit(` is a method call.
      /(?<![.\w])(?:xit|xtest|xdescribe|fit|fdescribe)\s*\(/,
    ],
    assertions: [EXPECT, ASSERT, SHOULD],
    suppressionDirectives: [
      /@ts-(?:ignore|expect-error|nocheck)\b/,
      /eslint-disable/,
      /biome-ignore\b/,
      /(?:c8|istanbul)\s+ignore\b/,
    ],
    manifests: [{ path: "package.json", reader: "package-json" }],
    lockfiles: ["package-lock.json", "yarn.lock", "pnpm-lock.yaml", "npm-shrinkwrap.json"],
    envAccess: [/process\.env/, /import\.meta\.env/],
  },
  {
    name: "Python",
    extensions: ["py", "pyi"],
    repositoryExtensions: ["py"],
    grammars: { py: "python" },
    comments: "hash",
    testNames: ["*_test.*", "test_*.py"],
    // `conftest.py` holds pytest fixtures, so it is test code but no runner collects it as a test.
    testPaths: ["conftest.py"],
    disablingMarkers: [
      /@pytest\.mark\.(?:skip|skipif|xfail)\b/,
      /@unittest\.skip/,
      /\.skipTest\s*\(/,
    ],
    assertions: [ASSERT],
    suppressionDirectives: [/noqa\b/, /type:\s*ignore\b/, /pylint:\s*disable\b/],
    manifests: [
      { path: "pyproject.toml", reader: /^([+-])\s*"([A-Za-z0-9_.-]+)\s*(?:==|>=|<=|~=|!=|>|<)/ },
      {
        path: "requirements*.txt",
        reader: /^([+-])\s*([A-Za-z0-9_.-]+)\s*(?:==|>=|<=|~=|!=|>|<)/,
      },
    ],
    lockfiles: ["poetry.lock", "uv.lock", "Pipfile.lock"],
    envAccess: [/os\.environ/],
  },
  {
    name: "Go",
    extensions: ["go"],
    grammars: { go: "go" },
    comments: "c",
    testNames: ["*_test.*"],
    disablingMarkers: [/\bt\.Skip(?:f|Now)?\s*\(/],
    assertions: [
      ASSERT,
      /\bt\.(?:Errorf?|Fatalf?|Fail(?:Now)?)\s*\(/,
      // testify's `require.Equal(` is CamelCase where Node's `require.resolve(` is not.
      /\brequire\.(?!New\b)[A-Z]\w*\s*\(/,
    ],
    suppressionDirectives: [/nolint\b/],
    manifests: [{ path: "go.mod", reader: /^([+-])\s*(?:require\s+)?([A-Za-z0-9._/-]+)\s+v\d+\./ }],
    lockfiles: ["go.sum"],
    envAccess: [/os\.Getenv/],
  },
  {
    name: "Rust",
    extensions: ["rs"],
    comments: "c",
    testNames: [],
    // Cargo builds each `.rs` file directly in `tests/` as an integration test.
    collectedTests: ["**/tests/*.rs"],
    inlineTests: true,
    disablingMarkers: [/#\[ignore\b/],
    assertions: [ASSERT],
    suppressionAttributes: [/#!?\[allow\(/],
    manifests: [{ path: "Cargo.toml", reader: "cargo" }],
    lockfiles: ["Cargo.lock"],
  },
  {
    name: "Java",
    extensions: ["java"],
    comments: "c",
    testNames: ["*Test.java", "*Tests.java", "*IT.java"],
    disablingMarkers: [JUNIT_DISABLED],
    assertions: [ASSERT],
    suppressionAttributes: [/@SuppressWarnings\b/],
    manifests: [{ path: "pom.xml" }],
  },
  {
    name: "Kotlin",
    extensions: ["kt", "kts"],
    repositoryExtensions: ["kt"],
    comments: "c",
    testNames: ["*Test.kt", "*Tests.kt", "*Spec.kt"],
    // Gradle and Kotlin Multiplatform test source sets, named one by one: `src/*Test/` would also
    // take production directories such as `src/abTest/`.
    testPaths: [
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
    ],
    disablingMarkers: [JUNIT_DISABLED],
    assertions: [ASSERT],
    manifests: [{ path: "*.gradle.kts" }],
  },
  {
    name: "C#",
    extensions: ["cs"],
    comments: "c",
    testNames: ["*Test.cs", "*Tests.cs"],
    testPaths: ["**/*.Tests/**", "**/*.UnitTests/**", "**/*.IntegrationTests/**"],
    manifests: [
      { path: "*.csproj" },
      { path: "Directory.Packages.props" },
      { path: "packages.config" },
    ],
  },
  {
    name: "Ruby",
    extensions: ["rb", "rake"],
    repositoryExtensions: ["rb"],
    comments: "hash",
    testNames: ["*_test.*", "*_spec.*"],
    // RSpec only: other ecosystems keep API specifications such as `api/spec/openapi.yaml` in `spec/`.
    testPaths: ["**/spec/**/*.rb"],
    assertions: [EXPECT, SHOULD],
    lockfiles: ["Gemfile.lock"],
    envAccess: [/ENV\[/],
    manifests: [{ path: "Gemfile" }, { path: "*.gemspec" }],
  },
  {
    name: "PHP",
    extensions: ["php"],
    comments: "c",
    testNames: ["*Test.php"],
    assertions: [ASSERT],
    lockfiles: ["composer.lock"],
    manifests: [{ path: "composer.json" }],
  },
  {
    name: "Swift",
    extensions: ["swift"],
    comments: "c",
    testNames: ["*Tests.swift"],
    assertions: [/\bXCTAssert\w*\s*\(/],
    manifests: [{ path: "Package.swift" }],
  },
  {
    name: "Scala",
    extensions: ["scala"],
    comments: "c",
    testNames: ["*Spec.scala", "*Suite.scala"],
    assertions: [ASSERT],
    manifests: [{ path: "build.sbt" }],
  },
  {
    name: "Groovy",
    extensions: ["groovy", "gradle"],
    repositoryExtensions: [],
    comments: "c",
    testNames: ["*Spec.groovy", "*Test.groovy"],
    assertions: [ASSERT],
    manifests: [{ path: "*.gradle" }],
  },
  {
    name: "Elixir",
    extensions: ["ex", "exs"],
    repositoryExtensions: [],
    comments: "hash",
    testNames: ["*_test.*"],
    assertions: [ASSERT],
    manifests: [{ path: "mix.exs" }],
  },
  {
    name: "Dart",
    extensions: ["dart"],
    repositoryExtensions: [],
    comments: "c",
    testNames: ["*_test.*"],
    testPaths: ["**/integration_test/**", "**/test_driver/**"],
    assertions: [EXPECT],
    generatedMocks: ["*.mocks.dart"],
    generatedPaths: ["*.g.dart", "*.freezed.dart", "*.gr.dart", "*.gen.dart"],
    lockfiles: ["pubspec.lock"],
    manifests: [{ path: "pubspec.yaml" }],
  },
  {
    name: "C / C++",
    extensions: ["c", "h", "cc", "cpp", "cxx", "hh", "hpp"],
    repositoryExtensions: ["c", "h", "cc", "cpp", "hpp"],
    comments: "c-preprocessed",
    // Including Chromium-style unit tests.
    testNames: ["*_test.*", "*_unittest.*"],
    manifests: [{ path: "conanfile.txt" }, { path: "vcpkg.json" }],
  },
  {
    name: "Haskell",
    extensions: ["hs"],
    repositoryExtensions: [],
    comments: "haskell",
    testNames: ["*Spec.hs"],
    manifests: [{ path: "*.cabal" }, { path: "package.yaml" }],
  },
];

/**
 * Extensions of files that are not programs, so there is nothing in them to judge. Any other
 * extension without a language counts as a program that the analysis cannot read.
 */
export const NON_PROGRAM_EXTENSIONS: ReadonlySet<string> = new Set([
  // Data and configuration
  ...["jsonc", "json5", "jsonl", "ndjson", "csv", "tsv", "xml", "plist", "properties", "conf"],
  ...["config", "props", "targets", "sln", "resx", "tf", "tfvars", "hcl", "dockerfile", "lock"],
  // Interface and schema definitions
  ...["proto", "graphql", "gql", "avsc", "prisma"],
  // Text, markup and styles
  ...["txt", "log", "pdf", "po", "pot", "xlf", "strings", "html", "htm", "css", "scss", "sass"],
  ...["less", "map", "patch", "diff"],
  // Images, fonts, audio and video
  ...["svg", "png", "jpg", "jpeg", "gif", "webp", "avif", "ico", "bmp", "woff", "woff2", "ttf"],
  ...["otf", "eot", "mp3", "wav", "ogg", "mp4", "webm", "mov"],
  // Archives and binaries
  ...["zip", "gz", "tgz", "tar", "jar", "wasm", "bin"],
]);

const BY_EXTENSION: ReadonlyMap<string, LanguageDefinition> = new Map(
  LANGUAGES.flatMap((language) => language.extensions.map((ext) => [ext, language] as const)),
);

/** The language of a lower-case extension without its dot. */
export function languageOfExtension(extension: string): LanguageDefinition | undefined {
  return BY_EXTENSION.get(extension);
}

/** What the languages list under one key, each entry once. */
export function collect<T>(
  listOf: (language: LanguageDefinition) => ReadonlyArray<T> | undefined,
): Array<T> {
  return [...new Set(LANGUAGES.flatMap((language) => listOf(language) ?? []))];
}

/** Matches where the prefix is followed by any of the patterns that the languages list under one key. */
export function patternOf(
  listOf: (language: LanguageDefinition) => ReadonlyArray<RegExp> | undefined,
  prefix = "",
): RegExp {
  const alternatives = collect(listOf).map((pattern) => pattern.source);
  return new RegExp(`${prefix}(?:${alternatives.join("|")})`);
}
