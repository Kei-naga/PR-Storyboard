import { parse as parseYaml } from "yaml";
import { z } from "zod";
import { NonEmptyStringSchema } from "../schemas/index.js";

export const DEFAULT_MAX_CHANGED_LINES = 20_000 as const;

/** What `.behavvy.yml` may hold; the READMEs list every setting (ADR-0036). */
export const RawStoryboardConfigSchema = z
  .object({
    language: z.enum(["ja", "en"]).optional(),
    noise: z
      .object({
        extra: z.array(NonEmptyStringSchema).optional(),
      })
      .strict()
      .optional(),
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
  noise: {
    extra: ReadonlyArray<string>;
  };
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
  noise: {
    extra: [],
  },
  risk: {
    authPaths: [],
  },
  limits: {
    maxChangedLines: DEFAULT_MAX_CHANGED_LINES,
  },
};

export function parseStoryboardConfig(yamlText: string): StoryboardConfig {
  const raw: unknown = parseYaml(yamlText);
  if (raw === null || raw === undefined) {
    return {
      language: DEFAULT_STORYBOARD_CONFIG.language,
      noise: { extra: [] },
      risk: { authPaths: [] },
      limits: { maxChangedLines: DEFAULT_MAX_CHANGED_LINES },
    };
  }
  const parsed = RawStoryboardConfigSchema.parse(raw);
  return {
    language: parsed.language ?? DEFAULT_STORYBOARD_CONFIG.language,
    noise: {
      extra: parsed.noise?.extra ?? [],
    },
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
