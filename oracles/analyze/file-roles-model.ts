// Test-free companion of risk-file-roles.oracle.test.ts: the history grammar and the model that
// predicts how a file's role (test, doc, code) shapes the deterministic risk signals. Kept out of
// the oracle file so probe scripts can import it without registering tests.

import fc from "fast-check";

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
  | "md"
  | "mdx"
  | "rst"
  | "adoc"
  | "yml"
  | "yaml"
  | "json"
  | "toml"
  | "ini"
  | "cfg"
  | "dotfile";

/** A test naming convention from the approved per-language list, or `plain` for none. */
export type Naming =
  | "plain"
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

/** Root directory of a file. Test directories, the docs directory, or a look-alike that is neither. */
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
  | "Foo.Tests"
  | "Foo.UnitTests"
  | "Foo.IntegrationTests"
  | "spec"
  | "docs"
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
  | "github-scripts";

export type Stem = "engine" | "security" | "session" | "latest";
/**
 * What the diff changes. `headed-comment` is `comment` with the `---`/`+++` file headers of a local
 * `git diff`, and `context` is a hunk with no changed line (the GitHub API omits headers).
 */
export type Content = "code" | "comment" | "headed-comment" | "mixed" | "env" | "context" | "none";
export type Status = "added" | "modified" | "deleted";

export interface RoleFile {
  prefix: Prefix;
  area: Area;
  stem: Stem;
  /** `${Ext}:${Naming}`, one of the conventions valid for that extension. */
  flavor: string;
  status: Status;
  content: Content;
  additions: number;
  deletions: number;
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

const NAMINGS_BY_EXT: Readonly<Record<Ext, ReadonlyArray<Naming>>> = {
  ts: ["plain", "dot-test", "dot-spec", "dot-test-d", "dot-cy"],
  tsx: ["plain", "dot-test", "dot-spec", "dot-cy"],
  js: ["plain", "dot-test", "dot-spec", "dot-cy"],
  py: ["plain", "test-prefix", "underscore-test", "conftest"],
  go: ["plain", "underscore-test"],
  rs: ["plain"],
  java: ["plain", "camel-test", "camel-tests", "camel-it"],
  kt: ["plain", "camel-test", "camel-tests", "camel-spec"],
  scala: ["plain", "camel-spec", "camel-suite"],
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
  md: ["plain"],
  mdx: ["plain"],
  rst: ["plain"],
  adoc: ["plain"],
  yml: ["plain"],
  yaml: ["plain"],
  json: ["plain"],
  toml: ["plain"],
  ini: ["plain"],
  cfg: ["plain"],
  dotfile: ["plain"],
};

export const ALL_FLAVORS: ReadonlyArray<string> = Object.entries(NAMINGS_BY_EXT).flatMap(
  ([ext, namings]) => namings.map((naming) => `${ext}:${naming}`),
);

// The approved test directories. `spec/` is a test directory for Ruby only, and `testing/` is a
// look-alike that the convention list leaves out (Go keeps production helpers there).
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
  "Foo.Tests",
  "Foo.UnitTests",
  "Foo.IntegrationTests",
]);

const DOC_EXTS: ReadonlySet<Ext> = new Set<Ext>(["md", "mdx", "rst", "adoc"]);
const DATA_EXTS: ReadonlySet<Ext> = new Set<Ext>(["yml", "yaml", "json", "toml", "ini", "cfg"]);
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
const AUTH_KEYWORD_STEMS: ReadonlySet<Stem> = new Set<Stem>(["security", "session"]);

const COMMENT_LINES_BY_EXT: Readonly<Record<Ext, ReadonlyArray<string>>> = (() => {
  const cLike = ["// note", "/* block", " * detail", " */"];
  const hash = ["# note", "#"];
  // A removed "-- note" line would read as a "--- " diff header, so the SQL comment has no space.
  const dashes = ["--note"];
  const html = ["<!-- note -->"];
  return {
    ts: cLike,
    tsx: cLike,
    js: cLike,
    go: cLike,
    rs: cLike,
    java: cLike,
    kt: cLike,
    scala: cLike,
    groovy: cLike,
    cs: cLike,
    php: cLike,
    swift: cLike,
    dart: cLike,
    cc: cLike,
    json: cLike,
    adoc: cLike,
    py: hash,
    rb: hash,
    exs: hash,
    yml: hash,
    yaml: hash,
    toml: hash,
    ini: hash,
    cfg: hash,
    dotfile: hash,
    sql: dashes,
    hs: dashes,
    md: html,
    mdx: html,
    // reStructuredText comments (`..`) are not comment lines to the detector. Doc files never carry
    // path-based risks, so whether a doc diff counts as comment-only is unobservable.
    rst: [".. note"],
  };
})();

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

/**
 * The subject a test file is named after: the stem as that language's convention spells it. A
 * dotfile such as `.engine` has no extension, so its whole name is its subject.
 */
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
  switch (naming) {
    case "plain":
      return ext === "dotfile" ? s : `${s}.${ext}`;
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

const AREA_DIRS: Readonly<Record<Area, string>> = {
  core: "core",
  auth: "auth",
  config: "config",
  migrations: "migrations",
  migrate: "migrate",
  guarded: "guarded",
  "github-workflows": ".github/workflows",
  "github-scripts": ".github/scripts",
};

export function renderPath(file: RoleFile): string {
  const segments = [file.prefix, AREA_DIRS[file.area], renderBasename(file)];
  return segments.filter((segment) => segment.length > 0).join("/");
}

function renderFileHeaders(file: RoleFile): Array<string> {
  const path = renderPath(file);
  return [
    file.status === "added" ? "--- /dev/null" : `--- a/${path}`,
    file.status === "deleted" ? "+++ /dev/null" : `+++ b/${path}`,
  ];
}

export function renderPatch(file: RoleFile): string | undefined {
  if (file.content === "none") {
    return undefined;
  }
  if (file.content === "context") {
    return ["@@ -1,2 +1,2 @@", " value_context = 0", " value_more = 1"].join("\n");
  }
  const { ext } = splitFlavor(file.flavor);
  const comments = COMMENT_LINES_BY_EXT[ext];
  const body: Array<string> =
    file.content === "code"
      ? ["value_one = 1", "value_two = 2"]
      : file.content === "comment" || file.content === "headed-comment"
        ? [...comments, ""]
        : file.content === "mixed"
          ? [...comments, "value_one = 1"]
          : ["value_one = 1", envLine(ext)];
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
    naming !== "plain" || TEST_PREFIXES.has(file.prefix) || (file.prefix === "spec" && ext === "rb")
  );
}

export function isDocFile(file: RoleFile): boolean {
  return DOC_EXTS.has(splitFlavor(file.flavor).ext) || file.prefix === "docs";
}

/** A code file counts toward `test-insufficient`: not a test, doc, data file, or under `.github/`. */
export function isCodeFile(file: RoleFile): boolean {
  return (
    !isTestFile(file) &&
    !isDocFile(file) &&
    !DATA_EXTS.has(splitFlavor(file.flavor).ext) &&
    !file.area.startsWith("github-")
  );
}

export function hasAuthKeyword(file: RoleFile): boolean {
  return file.area === "auth" || AUTH_KEYWORD_STEMS.has(file.stem);
}

/** File headers are not changed lines, and a hunk with no changed line is not comment-only. */
export function isCommentOnly(file: RoleFile): boolean {
  return file.content === "comment" || file.content === "headed-comment";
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
    if (plainRole && (file.area === "config" || addsEnvReference(file))) {
      signal("config-env", "medium", `Environment or configuration changed: ${path}`, [path]);
    }
    if (file.area === "guarded" || (plainRole && hasAuthKeyword(file) && !isCommentOnly(file))) {
      signal("auth-permission", "high", `Authentication or permission path changed: ${path}`, [
        path,
      ]);
    }
    if (isTestFile(file) && file.status === "deleted") {
      const subject = renderedStem(file);
      const implementations = plan.files
        .filter(
          (other) =>
            other.status === "deleted" &&
            !isTestFile(other) &&
            !isDocFile(other) &&
            renderedStem(other) === subject,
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

  const codeFiles = plan.files.filter(isCodeFile);
  const codeLines = codeFiles.reduce((sum, file) => sum + file.additions + file.deletions, 0);
  if (codeLines >= 50 && !plan.files.some(isTestFile)) {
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

const prefixArb: fc.Arbitrary<Prefix> = fc.constantFrom<Prefix>(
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
  "Foo.Tests",
  "Foo.UnitTests",
  "Foo.IntegrationTests",
  "spec",
  "docs",
  "testing",
);
const stemArb: fc.Arbitrary<Stem> = fc.constantFrom<Stem>(
  "engine",
  "security",
  "session",
  "latest",
);
const flavorArb: fc.Arbitrary<string> = fc.constantFrom(...ALL_FLAVORS);
const statusArb: fc.Arbitrary<Status> = fc.constantFrom<Status>("added", "modified", "deleted");
const contentArb: fc.Arbitrary<Content> = fc.constantFrom<Content>(
  "code",
  "comment",
  "headed-comment",
  "mixed",
  "env",
  "context",
  "none",
);

const sharedFields = {
  stem: stemArb,
  flavor: flavorArb,
  status: statusArb,
  content: contentArb,
  additions: fc.integer({ min: 0, max: 40 }),
  deletions: fc.integer({ min: 0, max: 20 }),
};

// `.github/` only exists at the repository root, so its areas take no prefix.
export const roleFileArbitrary: fc.Arbitrary<RoleFile> = fc.oneof(
  fc.record({
    prefix: prefixArb,
    area: fc.constantFrom<Area>("core", "auth", "config", "migrations", "migrate", "guarded"),
    ...sharedFields,
  }),
  fc.record({
    prefix: fc.constant<Prefix>(""),
    area: fc.constantFrom<Area>("github-workflows", "github-scripts"),
    ...sharedFields,
  }),
);

export const rolePlanArbitrary: fc.Arbitrary<RolePlan> = fc.record({
  files: fc.uniqueArray(roleFileArbitrary, {
    minLength: 1,
    maxLength: 5,
    selector: renderPath,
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
    ...overrides,
  };
}

// ---------------------------------------------------------------------------------------------
// Export-bearing files for the public-api and unused-export laws: one added file per history.
// ---------------------------------------------------------------------------------------------

const EXPORT_EXTS: ReadonlySet<Ext> = new Set<Ext>(["ts", "tsx", "js", "py", "go", "rs"]);
export const EXPORT_FLAVORS: ReadonlyArray<string> = ALL_FLAVORS.filter((flavor) =>
  EXPORT_EXTS.has(splitFlavor(flavor).ext),
);

export const exportFileArbitrary: fc.Arbitrary<RoleFile> = fc.record({
  prefix: prefixArb,
  area: fc.constant<Area>("core"),
  stem: stemArb,
  flavor: fc.constantFrom(...EXPORT_FLAVORS),
  status: fc.constant<Status>("added"),
  content: fc.constant<Content>("code"),
  additions: fc.constant(3),
  deletions: fc.constant(0),
});

/** The source of an added file that declares one exported symbol, and that symbol. */
export function renderExportSource(file: RoleFile): { content: string; name: string } {
  const { ext } = splitFlavor(file.flavor);
  const capital = `${file.stem.charAt(0).toUpperCase()}${file.stem.slice(1)}Api`;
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
