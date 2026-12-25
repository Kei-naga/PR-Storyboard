import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import {
  parseStoryboardConfig,
  RawStoryboardConfigSchema,
} from "../../../src/core/analyze/config.js";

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
