import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import {
  parseStoryboardConfig,
  RawStoryboardConfigSchema,
} from "../../../src/core/analyze/config.js";
import { LANGUAGES, type LanguageDefinition } from "../../../src/core/analyze/languages.js";

const { version } = JSON.parse(readFileSync("package.json", "utf8")) as { version: string };

const codeBlocks = (markdown: string, language: string): string[] =>
  [...markdown.matchAll(/^```(\w+)\r?\n([\s\S]*?)^```\r?$/gm)]
    .filter((match) => match[1] === language)
    .map((match) => match[2] ?? "");

const joinPath = (prefix: string, key: string) => (prefix === "" ? key : `${prefix}.${key}`);

/** Every setting the schema accepts, as a dotted path such as `risk.auth_paths`. */
function settingPaths(schema: unknown, prefix = ""): string[] {
  if (schema instanceof z.ZodOptional) return settingPaths(schema.unwrap(), prefix);
  if (!(schema instanceof z.ZodObject)) return [prefix];
  return Object.entries(schema.shape).flatMap(([key, child]) =>
    settingPaths(child, joinPath(prefix, key)),
  );
}

function writtenPaths(value: unknown, prefix = ""): string[] {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return [prefix];
  return Object.entries(value).flatMap(([key, child]) =>
    writtenPaths(child, joinPath(prefix, key)),
  );
}

/** Tier A of ADR-0026: the analysis can judge every item for the language. */
const isFullySupported = (language: LanguageDefinition): boolean =>
  language.extensions.some((extension) => language.grammars?.[extension] !== undefined) &&
  language.disablingMarkers !== undefined &&
  language.assertions !== undefined &&
  (language.manifests ?? []).every((manifest) => manifest.reader !== undefined);

const languageNames = (fullySupported: boolean): string[] =>
  LANGUAGES.filter((language) => isFullySupported(language) === fullySupported)
    .map((language) => language.name)
    .sort();

describe.each(["README.md", "README.ja.md"])("%s", (file) => {
  const readme = readFileSync(file, "utf8");

  it("shows one valid configuration that names every setting", () => {
    const examples = codeBlocks(readme, "yaml");
    expect(examples).toHaveLength(1);
    const example = examples[0] ?? "";
    expect(() => parseStoryboardConfig(example)).not.toThrow();
    expect(writtenPaths(parseYaml(example)).sort()).toEqual(
      settingPaths(RawStoryboardConfigSchema).sort(),
    );
  });

  it("lists every language under the support it has", () => {
    const [, , full, partial] = readme.split(/\r?\n/).filter((line) => line.startsWith("|"));
    const listed = (row: string | undefined) => row?.split("|")[2]?.trim().split(", ").sort();
    expect(listed(full)).toEqual(languageNames(true));
    expect(listed(partial)).toEqual(languageNames(false));
  });

  it("pins the version of this package everywhere", () => {
    const pinned = [...readme.matchAll(/\bbehavvy@([\w.+-]+)/g)].map((match) => match[1]);
    expect(new Set(pinned)).toEqual(new Set([version]));
  });
});

it("gives the same settings to copy in both languages", () => {
  const [en, ja] = ["README.md", "README.ja.md"].map((file) => {
    const readme = readFileSync(file, "utf8");
    return {
      json: codeBlocks(readme, "json").map((block): unknown => JSON.parse(block)),
      yaml: codeBlocks(readme, "yaml").map((block): unknown => parseYaml(block)),
    };
  });
  expect(en?.json).toHaveLength(2);
  expect(ja).toEqual(en);
});
