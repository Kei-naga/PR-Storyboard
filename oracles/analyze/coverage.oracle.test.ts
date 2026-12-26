/**
 * This oracle owns what the facts say about their own coverage: which items were not judged for the
 * changed files, and how much of the repository was read. It is checked on the `coverage` that
 * `analyzePr` and `analyzePrDeep` return. It owns
 * `src/core/analyze/coverage.ts` and `src/core/analyze/analyze-pr.ts#analyzePr`, which puts the
 * result in the facts.
 *
 * ```ts
 * analyzePr(prChanging("tests/a_test.rb")).coverage.unjudged
 * // → [{ item: "syntax", language: "Ruby", files: ["tests/a_test.rb"] },
 * //    { item: "disabling", language: "Ruby", files: ["tests/a_test.rb"] }]
 * analyzePr(prChanging("src/a.ts")).coverage.unjudged // → []
 * (await analyzePrDeep(pr, { repoSnapshot })).coverage.repository
 * // → { depth: "head-and-base", sourcesRead: 2000, sourcesTotal: 3120 }
 * ```
 *
 * Why list what was not judged? A pull request that deletes C# endpoints and one that has nothing to
 * report both came out with no signals. Silence is only worth something where the analysis looked.
 *
 * For every pull request, `unjudged` holds exactly the items that apply to its changed files and
 * that the analysis cannot judge for their language (docs/adr/0026-language-support-tiers.md; issue
 * #127; Decision by Kei-naga (GitHub Kei-naga), 2026-12-25). Syntax applies to a source file,
 * disabling and assertions to a surviving test, and new dependencies to a surviving manifest. A file
 * that is noise, a doc, a data file, a test input, or not a program has nothing to judge. A file is
 * a doc by its extension, so a program under `docs/` is judged like any other (issue #168).
 *
 * For every pull request and repository state, `repository` is the depth that was analyzed and the
 * number of tracked source files that were read, out of all of them (issue #127; Decision by
 * Kei-naga (GitHub Kei-naga), 2026-12-25). An analysis that never read the repository counts none.
 *
 * The model holds its own table of names: what language each one is and what is missing there. It
 * never reads production's definitions, so raising a language's support has to change this table.
 *
 * Limits: tests that a path cannot show (Rust's inline tests, Django's `tests.py`), manifests of
 * languages without a definition, extensionless scripts, and patches that GitHub omits are not
 * reported as unjudged. A parser that fails to load is not reflected. A pull request with only noise
 * files is not analyzed against the repository, so it is patch-only. Reading the snapshot from git
 * is checked by unit tests.
 */

import { differs, type Observation, oracleProperty, pass, violation } from "@tanstack/oracles";
import fc from "fast-check";
import { analyzePr, analyzePrDeep, createRegexCodeParser } from "../../src/core/analyze/index.js";
import type { PrData } from "../../src/core/schemas/index.js";

type Observe = (checkpoint: string, value: unknown) => void;

function check(
  law: string,
  checkpoint: string,
  observations: ReadonlyArray<Observation>,
  expected: unknown,
) {
  const threw = observations.find((obs) => obs.checkpoint === "threw");
  if (threw !== undefined) {
    return violation("threw", `production threw: ${String(threw.value)}`, law, {
      actual: threw.value,
      expected: "no throw",
    });
  }
  const seen = observations.find((obs) => obs.checkpoint === checkpoint)?.value ?? "no observation";
  return differs(checkpoint, law, seen, expected, `${checkpoint} differed from the model`) ?? pass;
}

const describeError = (error: unknown): string =>
  error instanceof Error ? `${error.name}: ${error.message}` : String(error);

function toPr(files: ReadonlyArray<{ path: string; status: Status }>): PrData {
  return {
    schemaVersion: 3,
    repo: "example/app",
    pullRequest: {
      number: 127,
      title: "Change files",
      body: "",
    },
    baseSha: "1111111",
    headSha: "2222222",
    commits: [],
    files: files.map(({ path, status }) => ({ path, status, additions: 1, deletions: 1 })),
  };
}

type Status = "added" | "modified" | "deleted";

// ---------------------------------------------------------------------------------------------
// Law 1: what was not judged.
// ---------------------------------------------------------------------------------------------

const UNJUDGED_LAW = "facts-list-unjudged-items";

type Item = "syntax" | "disabling" | "assertions" | "dependency";

const ITEMS: ReadonlyArray<Item> = ["syntax", "disabling", "assertions", "dependency"];

interface Kind {
  language: string;
  missing: ReadonlyArray<Item>;
}

const names = (language: string, missing: ReadonlyArray<Item>, list: string) =>
  list.split(" ").map((name) => [name, { language, missing }] as const);

/** Every kind of file with something to judge, with what the analysis cannot judge there. */
const KINDS: ReadonlyMap<string, Kind> = new Map([
  ...names("TypeScript / JavaScript", [], "a.ts a.mts a.cts a.tsx a.js a.mjs a.cjs a.jsx a.d.ts"),
  ...names("Python", [], "a.py"),
  ...names("Python", ["syntax"], "a.pyi"),
  ...names("Go", [], "a.go"),
  ...names("Rust", ["syntax"], "a.rs LEGACY.RS"),
  ...names("Java", ["syntax"], "A.java"),
  ...names("Java", ["dependency"], "pom.xml"),
  ...names("Kotlin", ["syntax"], "A.kt a.kts"),
  ...names("Kotlin", ["syntax", "dependency"], "build.gradle.kts"),
  ...names("Ruby", ["syntax", "disabling"], "a.rb a.rake"),
  ...names("Ruby", ["dependency"], "Gemfile a.gemspec"),
  ...names("PHP", ["syntax", "disabling"], "a.php"),
  ...names("PHP", ["dependency"], "composer.json"),
  ...names("Swift", ["syntax", "disabling"], "a.swift"),
  ...names("Swift", ["syntax", "disabling", "dependency"], "Package.swift"),
  ...names("Scala", ["syntax", "disabling"], "A.scala"),
  ...names("Scala", ["dependency"], "build.sbt"),
  ...names("Groovy", ["syntax", "disabling"], "a.groovy"),
  ...names("Groovy", ["syntax", "disabling", "dependency"], "build.gradle"),
  ...names("Elixir", ["syntax", "disabling"], "a.ex a.exs"),
  ...names("Elixir", ["syntax", "disabling", "dependency"], "mix.exs"),
  ...names("Dart", ["syntax", "disabling"], "a.dart"),
  ...names("Dart", ["dependency"], "pubspec.yaml"),
  ...names("C#", ["syntax", "disabling", "assertions"], "A.cs"),
  ...names("C#", ["dependency"], "App.csproj Directory.Packages.props packages.config"),
  ...names("C / C++", ["syntax", "disabling", "assertions"], "a.c a.h a.cc a.cpp a.cxx a.hh a.hpp"),
  ...names("C / C++", ["dependency"], "conanfile.txt vcpkg.json"),
  ...names("Haskell", ["syntax", "disabling", "assertions"], "A.hs"),
  ...names("Haskell", ["dependency"], "a.cabal package.yaml"),
  // A language without a definition goes by its extension.
  ...["lua", "sh", "sql", "vue", "zig"].flatMap((extension) =>
    names(`.${extension}`, ["syntax", "disabling", "assertions"], `a.${extension}`),
  ),
]);

/** Files with nothing left unjudged: a manifest that is read, or not a program at all. */
const SETTLED: ReadonlyArray<string> = [
  "package.json pyproject.toml requirements-dev.txt go.mod Cargo.toml",
  "Makefile Dockerfile.prod .gitignore .env.local README.md notes.rst config.yml data.json tsconfig.jsonc a.ini",
  "page.html site.css site.scss logo.svg logo.png font.woff2 clip.mp4 app.zip table.csv notes.txt",
  "api.proto schema.graphql event.avsc schema.prisma main.tf layout.xml App.sln Strings.resx app.properties",
].flatMap((line) => line.split(" "));

const PLACES = ["src", "tests", "tests/testdata", "docs", "vendor"] as const;
type Place = (typeof PLACES)[number];

interface ChangedFile {
  place: Place;
  name: string;
  status: Status;
}

type Change = ReadonlyArray<ChangedFile>;

const pathOf = ({ place, name }: ChangedFile, i: number): string => `${place}/p${i}/${name}`;

interface Unjudged {
  item: Item;
  language: string;
  files: Array<string>;
}

function applies(item: Item, { place, status }: ChangedFile): boolean {
  if (place === "vendor") return false;
  if (item === "dependency") return status !== "deleted";
  if (place === "tests/testdata") return false;
  return item === "syntax" || (place === "tests" && status !== "deleted");
}

const byCodeUnit = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function modelUnjudged(change: Change): Array<Unjudged> {
  const rows: Array<Unjudged> = [];
  change.forEach((file, i) => {
    const kind = KINDS.get(file.name);
    for (const item of kind?.missing ?? []) {
      if (kind === undefined || !applies(item, file)) continue;
      const row = rows.find((r) => r.item === item && r.language === kind.language);
      if (row === undefined) {
        rows.push({ item, language: kind.language, files: [pathOf(file, i)] });
      } else {
        row.files.push(pathOf(file, i));
      }
    }
  });
  for (const row of rows) row.files.sort(byCodeUnit);
  return rows.sort(
    (a, b) => ITEMS.indexOf(a.item) - ITEMS.indexOf(b.item) || byCodeUnit(a.language, b.language),
  );
}

const ALL_NAMES = [...KINDS.keys(), ...SETTLED];

const everyNameIn = (place: Place, status: Status): Change =>
  ALL_NAMES.map((name) => ({ place, name, status }));

const holdsEveryName = (change: Change, place: Place, status: Status): boolean =>
  ALL_NAMES.every((name) =>
    change.some((f) => f.name === name && f.place === place && f.status === status),
  );

const EVERY_NAME: ReadonlyArray<{ state: string; place: Place; status: Status }> = [
  { state: "every kind of file in a source directory", place: "src", status: "modified" },
  { state: "every kind of file in a test directory", place: "tests", status: "added" },
  { state: "every kind of file deleted from tests", place: "tests", status: "deleted" },
  { state: "every kind of file as a test input", place: "tests/testdata", status: "modified" },
  { state: "every kind of file in a docs directory", place: "docs", status: "modified" },
  { state: "every kind of file as noise", place: "vendor", status: "modified" },
];

const SHARED: Change = [
  { place: "tests", name: "a.rb", status: "modified" },
  { place: "src", name: "A.cs", status: "modified" },
  { place: "src", name: "a.rb", status: "modified" },
];
const sharesLanguage = (change: Change): boolean =>
  modelUnjudged(change).some((row) => row.files.length > 1);

oracleProperty({
  id: UNJUDGED_LAW,
  owns: ["src/core/analyze/coverage.ts", "src/core/analyze/analyze-pr.ts#analyzePr"],
  law: {
    statement:
      "For every pull request, coverage.unjudged lists exactly the items (syntax, disabling, assertions, new dependencies) that apply to its changed files and that the analysis cannot judge for their language, each with the language and the files.",
    authority:
      "docs/adr/0026-language-support-tiers.md; issue #127; Decision by Kei-naga (GitHub Kei-naga), 2026-12-25: what a language's definition leaves out is reported as not judged, apart from nothing detected; Rust syntax, read by regular expressions, counts as not judged; issue #168; Decision by Kei-naga (GitHub Kei-naga), 2026-12-26: an extension (.md, .mdx, .rst, .adoc) alone makes a file a doc, so a docs/ directory decides no role",
    limits:
      "Tests a path cannot show, manifests of languages without a definition, extensionless scripts, omitted patches, and a parser that fails to load are not reported.",
  },
  histories: {
    arbitrary: fc.array(
      fc.record({
        place: fc.constantFrom(...PLACES),
        name: fc.constantFrom(...ALL_NAMES),
        status: fc.constantFrom<Status>("added", "modified", "deleted"),
      }),
      { maxLength: ALL_NAMES.length, size: "small" },
    ) as fc.Arbitrary<Change>,
    runs: 100,
    fixedSeeds: [127],
    states: [...EVERY_NAME.map(({ state }) => state), "several files of one language"],
    constructed: [
      ...EVERY_NAME.map(({ state, place, status }) => ({
        name: state,
        enters: [state],
        build: (): Change => everyNameIn(place, status),
      })),
      {
        name: "several files of one language",
        enters: ["several files of one language"],
        build: (): Change => SHARED,
      },
    ],
  },
  model: modelUnjudged,
  reached: (change) => [
    ...EVERY_NAME.filter(({ place, status }) => holdsEveryName(change, place, status)).map(
      ({ state }) => state,
    ),
    ...(sharesLanguage(change) ? ["several files of one language"] : []),
  ],
  driver: (change, observe: Observe) => {
    try {
      const pr = toPr(change.map((file, i) => ({ path: pathOf(file, i), status: file.status })));
      observe("unjudged", analyzePr(pr).coverage?.unjudged);
    } catch (error) {
      observe("threw", describeError(error));
    }
  },
  check: (_change, observations, expected) =>
    check(UNJUDGED_LAW, "unjudged", observations, expected),
  calibrations: [
    {
      name: "rejects silence about a language that is not judged",
      law: UNJUDGED_LAW,
      history: { constructed: "several files of one language" },
      driver: (_change, observe: Observe) => observe("unjudged", []),
    },
    {
      name: "rejects an item reported for a deleted test",
      law: UNJUDGED_LAW,
      history: { constructed: "every kind of file deleted from tests" },
      driver: (change, observe: Observe) =>
        observe(
          "unjudged",
          modelUnjudged(change.map((file) => ({ ...file, status: "modified" as const }))),
        ),
    },
  ],
});

// ---------------------------------------------------------------------------------------------
// Law 2: how much of the repository was read.
// ---------------------------------------------------------------------------------------------

const REPOSITORY_LAW = "facts-state-analysis-depth";

interface TrackedFile {
  name: string;
  read: boolean;
}

interface Repository {
  /** What was loaded of the repository, if anything. */
  loaded: "nothing" | "head" | "head and base";
  tracked: ReadonlyArray<TrackedFile>;
  /** Whether the pull request changes a file that is not noise. */
  changesCode: boolean;
}

const SOURCE_NAMES = ["a.ts", "a.py", "a.go", "a.rs", "A.java", "A.CS", "a.hpp"];
const OTHER_NAMES = ["logo.png", "README.md", "a.pyi", "a.dart", "a.lua", "Makefile", "data.json"];

const trackedPath = ({ name }: TrackedFile, i: number): string => `src/t${i}/${name}`;

type Depth =
  | { depth: "patch-only" }
  | { depth: "head-only" | "head-and-base"; sourcesRead: number; sourcesTotal: number };

function modelDepth({ loaded, tracked, changesCode }: Repository): Depth {
  if (loaded === "nothing" || !changesCode) return { depth: "patch-only" };
  const sources = tracked.filter(({ name }) => SOURCE_NAMES.includes(name));
  return {
    depth: loaded === "head" ? "head-only" : "head-and-base",
    sourcesRead: sources.filter(({ read }) => read).length,
    sourcesTotal: sources.length,
  };
}

const full: ReadonlyArray<TrackedFile> = [...SOURCE_NAMES, ...OTHER_NAMES].map((name) => ({
  name,
  read: true,
}));
const cut = full.map((file, i) => ({ ...file, read: i % 2 === 0 }));

interface RepositoryCase {
  state: string;
  repository: Repository;
  holds: (repository: Repository) => boolean;
}

const isCut = (repository: Repository): boolean => {
  const depth = modelDepth(repository);
  return depth.depth !== "patch-only" && depth.sourcesRead < depth.sourcesTotal;
};

const REPOSITORY_CASES: ReadonlyArray<RepositoryCase> = [
  {
    state: "no repository",
    repository: { loaded: "nothing", tracked: full, changesCode: true },
    holds: (r) => r.loaded === "nothing" && r.changesCode,
  },
  {
    state: "head without base",
    repository: { loaded: "head", tracked: full, changesCode: true },
    holds: (r) => modelDepth(r).depth === "head-only",
  },
  {
    state: "head and base, everything read",
    repository: { loaded: "head and base", tracked: full, changesCode: true },
    holds: (r) => modelDepth(r).depth === "head-and-base" && !isCut(r),
  },
  {
    state: "sources left unread",
    repository: { loaded: "head and base", tracked: cut, changesCode: true },
    holds: isCut,
  },
  {
    state: "only noise changed",
    repository: { loaded: "head and base", tracked: full, changesCode: false },
    holds: (r) => r.loaded !== "nothing" && !r.changesCode,
  },
];

oracleProperty({
  id: REPOSITORY_LAW,
  owns: ["src/core/analyze/coverage.ts", "src/core/analyze/analyze-pr.ts#analyzePr"],
  law: {
    statement:
      "For every pull request and repository state, coverage.repository is the depth that was analyzed (the patch only, head only, or head and base) and, beyond the patch, how many of the tracked source files were read.",
    authority:
      "issue #127; Decision by Kei-naga (GitHub Kei-naga), 2026-12-25: the facts state the depth of the analysis and whether the file limit cut it",
    limits:
      "Snapshots given to the analysis; reading them from git is checked by unit tests. A pull request with only noise files is patch-only.",
  },
  histories: {
    arbitrary: fc.record({
      loaded: fc.constantFrom("nothing", "head", "head and base"),
      tracked: fc.array(
        fc.record({
          name: fc.constantFrom(...SOURCE_NAMES, ...OTHER_NAMES),
          read: fc.boolean(),
        }),
        { maxLength: 14, size: "small" },
      ),
      changesCode: fc.boolean(),
    }) as fc.Arbitrary<Repository>,
    runs: 50,
    fixedSeeds: [127],
    states: REPOSITORY_CASES.map(({ state }) => state),
    constructed: REPOSITORY_CASES.map(({ state, repository }) => ({
      name: state,
      enters: [state],
      build: (): Repository => repository,
    })),
  },
  model: modelDepth,
  reached: (repository) =>
    REPOSITORY_CASES.filter(({ holds }) => holds(repository)).map(({ state }) => state),
  driver: async ({ loaded, tracked, changesCode }, observe: Observe) => {
    try {
      const pr = toPr([{ path: changesCode ? "src/a.ts" : "vendor/a.ts", status: "modified" }]);
      const trackedFiles = tracked.map(trackedPath);
      const facts = await analyzePrDeep(pr, {
        parser: createRegexCodeParser(),
        ...(loaded === "nothing"
          ? {}
          : {
              repoSnapshot: {
                trackedFiles,
                repoFiles: trackedFiles
                  .filter((_, i) => tracked[i]?.read === true)
                  .map((path) => ({ path, content: "" })),
                changedFilePairs: [],
                ...(loaded === "head and base" ? { baseFiles: [] } : {}),
              },
            }),
      });
      observe("repository", facts.coverage?.repository);
    } catch (error) {
      observe("threw", describeError(error));
    }
  },
  check: (_repository, observations, expected) =>
    check(REPOSITORY_LAW, "repository", observations, expected),
  calibrations: [
    {
      name: "rejects a cut reported as a full read",
      law: REPOSITORY_LAW,
      history: { constructed: "sources left unread" },
      driver: (repository, observe: Observe) => {
        const depth = modelDepth(repository);
        observe(
          "repository",
          depth.depth === "patch-only" ? depth : { ...depth, sourcesRead: depth.sourcesTotal },
        );
      },
    },
    {
      name: "rejects a missing base reported as compared",
      law: REPOSITORY_LAW,
      history: { constructed: "head without base" },
      driver: (repository, observe: Observe) =>
        observe("repository", { ...modelDepth(repository), depth: "head-and-base" }),
    },
  ],
});
