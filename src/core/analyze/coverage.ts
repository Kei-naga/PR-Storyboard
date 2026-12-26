import {
  type FactFile,
  type JudgedItem,
  JudgedItemSchema,
  type RepositoryCoverage,
  type Unjudged,
} from "../schemas/index.js";
import {
  DEFAULT_FILE_ROLES,
  type FileRoles,
  isDataPath,
  isDocPath,
  splitFileName,
} from "./file-roles.js";
import { matchGlob } from "./glob.js";
import { LANGUAGES, languageOfExtension, NON_PROGRAM_EXTENSIONS } from "./languages.js";
import { isRepositorySource, type RepoAnalysisSnapshot } from "./worktree.js";

const MANIFESTS = LANGUAGES.flatMap(({ name, manifests = [] }) =>
  manifests.map((manifest) => ({ ...manifest, language: name })),
);

const isProgram = (path: string, extension: string, roles: FileRoles): boolean =>
  extension !== "" &&
  !NON_PROGRAM_EXTENSIONS.has(extension) &&
  !matchGlob(path, "Dockerfile.*") &&
  !isDocPath(path) &&
  !isDataPath(path) &&
  !roles.isTestInputPath(path);

function unjudgedItemsOf(
  { path, status }: FactFile,
  roles: FileRoles,
): Array<[item: JudgedItem, language: string]> {
  const { extension } = splitFileName(path);
  const definition = languageOfExtension(extension);
  const manifest = MANIFESTS.find((candidate) => matchGlob(path, candidate.path));
  const items: Array<[JudgedItem, string]> = [];

  // `go.mod` or `App.csproj` is a known format, not a program in an unknown language.
  if (isProgram(path, extension, roles) && (definition !== undefined || manifest === undefined)) {
    const language = definition?.name ?? `.${extension}`;
    if (definition?.grammars?.[extension] === undefined) {
      items.push(["syntax", language]);
    }
    if (status !== "deleted" && roles.isTestCodePath(path)) {
      if (definition?.disablingMarkers === undefined) items.push(["disabling", language]);
      if (definition?.assertions === undefined) items.push(["assertions", language]);
    }
  }
  if (status !== "deleted" && manifest !== undefined && manifest.reader === undefined) {
    items.push(["dependency", manifest.language]);
  }
  return items;
}

/** The items that apply to the changed files but that no definition covers for their language. */
export function findUnjudged(
  files: ReadonlyArray<FactFile>,
  roles: FileRoles = DEFAULT_FILE_ROLES,
): Array<Unjudged> {
  const byItem = new Map(
    JudgedItemSchema.options.map((item) => [item, new Map<string, Array<string>>()]),
  );
  for (const file of files) {
    if (file.classification === "noise") continue;
    for (const [item, language] of unjudgedItemsOf(file, roles)) {
      const byLanguage = byItem.get(item) as Map<string, Array<string>>;
      byLanguage.set(language, [...(byLanguage.get(language) ?? []), file.path]);
    }
  }
  // Default sort() orders by UTF-16 code units, whatever the ICU build.
  return [...byItem].flatMap(([item, byLanguage]) =>
    [...byLanguage.keys()].sort().map((language) => ({
      item,
      language,
      files: (byLanguage.get(language) as Array<string>).sort(),
    })),
  );
}

export function measureRepositoryCoverage(
  snapshot: RepoAnalysisSnapshot | undefined,
): RepositoryCoverage {
  if (snapshot === undefined) {
    return { depth: "patch-only" };
  }
  const read = new Set(snapshot.repoFiles.map((file) => file.path));
  const sources = snapshot.trackedFiles.filter(isRepositorySource);
  return {
    depth: snapshot.baseFiles === undefined ? "head-only" : "head-and-base",
    sourcesRead: sources.filter((path) => read.has(path)).length,
    sourcesTotal: sources.length,
  };
}
