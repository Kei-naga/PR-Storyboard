import { parse as parseYaml } from "yaml";
import { z } from "zod";
import { NonEmptyStringSchema } from "../schemas/index.js";

/** Where a repository keeps its settings, from its root. */
export const CONFIG_PATH = ".behavvy.yml";

export const DEFAULT_MAX_CHANGED_LINES = 20_000 as const;

/** What `.behavvy.yml` may hold; the READMEs list every setting (ADR-0037). */
export const RawStoryboardConfigSchema = z
  .object({
    language: z.enum(["ja", "en"]).optional(),
    ignore: z.array(NonEmptyStringSchema).optional(),
    tests: z.array(NonEmptyStringSchema).optional(),
    risk: z
      .object({
        auth_paths: z.array(NonEmptyStringSchema).optional(),
        public_api_paths: z.array(NonEmptyStringSchema).optional(),
        module_dependencies: z.boolean().optional(),
      })
      .strict()
      .optional(),
    limits: z
      .object({
        max_changed_lines: z.number().int().min(1).optional(),
      })
      .strict()
      .optional(),
    publish: z
      .object({
        allow_private_pages: z.boolean().optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

export interface StoryboardConfig {
  language: "ja" | "en";
  /** Globs of the files to leave out of the analysis; the last match decides, `!` undoes. */
  ignore: ReadonlyArray<string>;
  /** Globs of the files to treat as tests, read the same way. */
  tests: ReadonlyArray<string>;
  risk: {
    authPaths: ReadonlyArray<string>;
    /** Files whose exports are the published contract; undefined when the repository names none. */
    publicApiPaths?: ReadonlyArray<string>;
    /** Whether a new dependency between modules is a risk; most repositories guard no boundary. */
    moduleDependencies?: boolean;
  };
  limits: {
    maxChangedLines: number;
  };
  publish?: {
    /** Whether boards may go to GitHub Pages although the repository is not public (ADR-0030). */
    allowPrivatePages?: boolean;
  };
}

export const DEFAULT_STORYBOARD_CONFIG: StoryboardConfig = {
  language: "en",
  ignore: [],
  tests: [],
  risk: {
    authPaths: [],
  },
  limits: {
    maxChangedLines: DEFAULT_MAX_CHANGED_LINES,
  },
};

export class ConfigError extends Error {
  constructor(source: string, problem: string) {
    super(`Invalid config ${source}: ${problem}`);
    this.name = "ConfigError";
  }
}

const TYPE_NAMES: Readonly<Record<string, string>> = {
  string: "text",
  int: "a whole number",
  number: "a number",
  boolean: "true or false",
  array: "a list",
  object: "a mapping of settings",
};

const quoteAll = (values: ReadonlyArray<unknown>): string =>
  values.map((value) => JSON.stringify(value)).join(" or ");

function describeIssue(issue: z.core.$ZodIssue): string {
  switch (issue.code) {
    case "invalid_value":
      return `expected ${quoteAll(issue.values)}`;
    case "invalid_type":
      return `expected ${TYPE_NAMES[issue.expected] ?? issue.expected}`;
    case "invalid_format":
      // Every text setting is a glob, and YAML reads an unquoted `!glob` as a tag on nothing.
      return "expected a glob; put one that starts with ! in quotes";
    case "too_small":
      return `expected ${issue.minimum} or more`;
    case "unrecognized_keys":
      return `unknown setting ${quoteAll(issue.keys)}`;
    default:
      return issue.message;
  }
}

function parseYamlConfig(yamlText: string, source: string): unknown {
  try {
    return parseYaml(yamlText);
  } catch (error) {
    // The lines after the first one only quote the file.
    const [summary = ""] = (error instanceof Error ? error.message : String(error)).split("\n");
    throw new ConfigError(source, summary.replace(/:$/, ""));
  }
}

/** `source` names the file in the message of the `ConfigError` an invalid config throws. */
export function parseStoryboardConfig(yamlText: string, source = CONFIG_PATH): StoryboardConfig {
  const raw = parseYamlConfig(yamlText, source);
  if (raw === null || raw === undefined) {
    return {
      language: DEFAULT_STORYBOARD_CONFIG.language,
      ignore: [],
      tests: [],
      risk: { authPaths: [] },
      limits: { maxChangedLines: DEFAULT_MAX_CHANGED_LINES },
    };
  }
  const checked = RawStoryboardConfigSchema.safeParse(raw);
  if (!checked.success) {
    const problems = checked.error.issues.map((issue) =>
      [...(issue.path.length > 0 ? [issue.path.join(".")] : []), describeIssue(issue)].join(": "),
    );
    throw new ConfigError(source, problems.join("; "));
  }
  const parsed = checked.data;
  return {
    language: parsed.language ?? DEFAULT_STORYBOARD_CONFIG.language,
    ignore: parsed.ignore ?? [],
    tests: parsed.tests ?? [],
    risk: {
      authPaths: parsed.risk?.auth_paths ?? [],
      ...(parsed.risk?.public_api_paths !== undefined
        ? { publicApiPaths: parsed.risk.public_api_paths }
        : {}),
      ...(parsed.risk?.module_dependencies !== undefined
        ? { moduleDependencies: parsed.risk.module_dependencies }
        : {}),
    },
    limits: {
      maxChangedLines: parsed.limits?.max_changed_lines ?? DEFAULT_MAX_CHANGED_LINES,
    },
    ...(parsed.publish?.allow_private_pages !== undefined
      ? { publish: { allowPrivatePages: parsed.publish.allow_private_pages } }
      : {}),
  };
}
