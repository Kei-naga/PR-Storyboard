import { describe, expect, it } from "vitest";
import {
  type AnalyzePrOptions,
  analyzePrDeep,
  ConfigError,
  type PrFile,
  parseStoryboardConfig,
} from "../../../src/core/index.js";
import { buildPr } from "../../support/builders/index.js";

const file = (path: string, rest: Partial<PrFile> = {}): PrFile => ({
  path,
  status: "modified",
  additions: 1,
  deletions: 0,
  patch: "@@ -1 +1,2 @@\n+export const a = 1;\n",
  ...rest,
});

const HIDE = 'noise:\n  extra: ["src/secret/**"]\n';
const GENERATED = "src/secret/** linguist-generated\n";

async function analyze(
  files: ReadonlyArray<PrFile>,
  baseSettings: { config?: string; gitattributes?: string } = {},
  options: AnalyzePrOptions = {},
) {
  const facts = await analyzePrDeep(
    buildPr().withFiles(files).withBaseSettings(baseSettings).build(),
    options,
  );
  return {
    included: facts.files
      .filter(({ classification }) => classification === "included")
      .map(({ path }) => path),
    settings: facts.risks.filter(({ title }) => title.startsWith("Behavvy settings changed")),
  };
}

describe("the settings a change is analyzed with", () => {
  it.each([
    [".behavvy.yml", { config: HIDE }],
    [".gitattributes", { gitattributes: GENERATED }],
  ])("applies %s of the base commit", async (_name, base) => {
    const files = [file("src/a.ts"), file("src/secret/b.ts")];
    expect((await analyze(files)).included).toEqual(["src/a.ts", "src/secret/b.ts"]);
    expect((await analyze(files, base)).included).toEqual(["src/a.ts"]);
  });

  it("does not let a change hide its own files, and reports the attempt", async () => {
    const { included, settings } = await analyze([
      file("src/secret/b.ts"),
      file(".behavvy.yml", { patch: '@@ -0,0 +1,2 @@\n+noise:\n+  extra: ["src/secret/**"]' }),
      file(".gitattributes", { patch: "@@ -0,0 +1 @@\n+src/secret/** linguist-generated" }),
    ]);
    expect(included).toContain("src/secret/b.ts");
    expect(settings).toEqual(
      [".behavvy.yml", ".gitattributes"].map((path) => ({
        kind: "config-env",
        constraint: "config",
        severity: "medium",
        title: `Behavvy settings changed: ${path}`,
        detail: "They decide which files boards leave out and which risks boards report.",
        evidence: [{ path }],
        hardToReverse: false,
      })),
    );
  });

  it("uses the settings it is given instead of the ones at the base, even invalid ones", async () => {
    const files = [file("src/a.ts"), file("src/secret/b.ts")];
    const config = parseStoryboardConfig('noise:\n  extra: ["src/a.ts"]\n');
    for (const base of [HIDE, "language: EN\n"]) {
      expect((await analyze(files, { config: base }, { config })).included).toEqual([
        "src/secret/b.ts",
      ]);
    }
    expect(
      (await analyze(files, { gitattributes: GENERATED }, { gitattributes: "" })).included,
    ).toEqual(["src/a.ts", "src/secret/b.ts"]);
  });

  it("stops on an invalid config at the base, naming where it is", async () => {
    await expect(analyze([file("src/a.ts")], { config: "language: EN\n" })).rejects.toThrow(
      new ConfigError(".behavvy.yml of example/app at aaaa1111", 'language: expected "ja" or "en"'),
    );
  });

  it.each<[string, PrFile, boolean]>([
    ["a deleted config", file(".behavvy.yml", { status: "deleted" }), true],
    [
      "a config moved away",
      file("old.yml", { status: "renamed", previousPath: ".behavvy.yml" }),
      true,
    ],
    [
      "attributes moved away without a patch",
      { path: "a", status: "renamed", previousPath: ".gitattributes", additions: 0, deletions: 0 },
      true,
    ],
    [
      "attributes too large for a patch",
      { path: ".gitattributes", status: "modified", additions: 9000, deletions: 0 },
      true,
    ],
    [
      "a removed linguist attribute",
      file(".gitattributes", { patch: "@@ -1 +0,0 @@\n-gen/** linguist-vendored" }),
      true,
    ],
    [
      "line endings next to a linguist attribute",
      file(".gitattributes", {
        patch: "@@ -1 +1,2 @@\n gen/** linguist-generated\n+* text=auto",
      }),
      false,
    ],
    ["a config that is not at the root", file("packages/a/.behavvy.yml"), false],
  ])("tells whether %s changes the settings", async (_name, changed, expected) => {
    for (const files of [[changed], [changed, file("src/a.ts")]]) {
      expect((await analyze(files)).settings).toHaveLength(expected ? 1 : 0);
    }
  });

  it("reports a settings change that the base config leaves out of the board", async () => {
    const { included, settings } = await analyze([file(".behavvy.yml")], {
      config: 'noise:\n  extra: [".behavvy.yml"]\n',
    });
    expect(included).toEqual([]);
    expect(settings).toHaveLength(1);
  });
});
