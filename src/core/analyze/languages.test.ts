import { describe, expect, it } from "vitest";
import { anyOf, collect, LANGUAGES, languageOfExtension } from "./languages.js";
import { selectCandidateRepoFiles } from "./worktree.js";

describe("LANGUAGES", () => {
  it("gives every extension to one language", () => {
    const extensions = LANGUAGES.flatMap((language) => language.extensions);

    expect(extensions).toEqual([...new Set(extensions)]);
  });

  it.each(LANGUAGES)(
    "keeps the per-extension settings of $name among its extensions",
    (language) => {
      const settings = [
        ...Object.keys(language.grammars ?? {}),
        ...(language.repositoryExtensions ?? []),
      ];

      expect(language.extensions).toEqual(expect.arrayContaining(settings));
    },
  );

  it("leaves no list empty, since a list that is present claims the item is judged", () => {
    const empty = LANGUAGES.flatMap(({ name, testNames, repositoryExtensions, ...optional }) =>
      Object.entries(optional)
        .filter(([, value]) => Array.isArray(value) && value.length === 0)
        .map(([key]) => `${name}: ${key}`),
    );

    expect(empty).toEqual([]);
  });

  it("uses only patterns that mean the same once joined", () => {
    const patterns = [
      ...collect((language) => language.disablingMarkers),
      ...collect((language) => language.assertions),
      ...collect((language) => language.suppressionDirectives),
      ...collect((language) => language.suppressionAttributes),
      ...collect((language) => language.envAccess),
    ];

    expect(patterns.filter((pattern) => pattern.flags !== "")).toEqual([]);
  });
});

describe("languageOfExtension", () => {
  it.each([
    ["tsx", "TypeScript / JavaScript"],
    ["pyi", "Python"],
    ["hpp", "C / C++"],
    ["lua", undefined],
    ["constructor", undefined],
  ])("reads %s as %s", (extension, name) => {
    expect(languageOfExtension(extension)?.name).toBe(name);
  });
});

describe("anyOf", () => {
  it("binds the alternatives together under a prefix", () => {
    const pattern = new RegExp(`^${anyOf([/a/, /b/])}$`);

    expect(["a", "b", "ab", "xb"].filter((text) => pattern.test(text))).toEqual(["a", "b"]);
  });
});

describe("repository source files", () => {
  const SOURCES = [
    ...["ts", "mts", "cts", "tsx", "js", "mjs", "cjs", "jsx", "py", "go", "rs", "java", "kt"],
    ...["cs", "rb", "php", "swift", "scala", "c", "h", "cc", "cpp", "hpp"],
  ];
  const OTHERS = ["pyi", "kts", "rake", "groovy", "ex", "dart", "cxx", "hh", "hs", "json", "md"];

  it("reads the files of each source extension and no others", () => {
    const paths = [...SOURCES, ...OTHERS].map((extension) => `src/a.${extension}`);

    expect(selectCandidateRepoFiles(paths, new Set())).toEqual(
      SOURCES.map((extension) => `src/a.${extension}`),
    );
  });
});
