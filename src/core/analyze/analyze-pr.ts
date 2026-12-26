import {
  type Exclusion,
  type FactFile,
  type FactRiskSignal,
  type Facts,
  type LineRange,
  type PrData,
  type PrFile,
  type PullRequestMeta,
  SCHEMA_VERSION,
} from "../schemas/index.js";
import { DEFAULT_STORYBOARD_CONFIG, type StoryboardConfig } from "./config.js";
import {
  classifyRisk,
  detectSchemaDefinitionChange,
  type RiskDraft,
} from "./constraint-signals.js";
import { findUnjudged } from "./coverage.js";
import {
  COMMENT_LINE_PATTERN,
  createFileRoles,
  type FileRoles,
  isCommentOnlyPatch,
  isDotenvPath,
  mayHoldInlineTests,
  SNAPSHOT_PATH_PATTERNS,
} from "./file-roles.js";
import { createLastMatch, type GlobRuleMatch, matchGlob } from "./glob.js";
import { collect, patternOf } from "./languages.js";
import { orderRisks } from "./risk-order.js";
import { detectVerificationChanges } from "./verification-changes.js";

export interface AnalyzePrOptions {
  gitattributes?: string;
  config?: StoryboardConfig;
}

const TEST_INSUFFICIENT_LINE_THRESHOLD = 50;

// Only names that settle a file's role by themselves. A directory such as `vendor/` or `dist/` holds
// hand-written code in some repositories, so each repository lists its own (ADR-0045).
const BUILT_IN_NOISE_PATTERNS: ReadonlyArray<ReadonlyArray<string>> = [
  collect((language) => language.lockfiles),
  SNAPSHOT_PATH_PATTERNS,
  ["**/__mocks__/**", "*.mock.*"],
  collect((language) => language.generatedMocks),
  ["**/fixtures/**", "**/__fixtures__/**"],
  ["**/__generated__/**", "*.min.js", "*.min.css"],
  collect((language) => language.generatedPaths),
];

const DB_MIGRATION_PATTERNS: ReadonlyArray<string> = [
  "**/migrations/**",
  "**/migrate/**",
  "**/schema.prisma",
  "*.sql",
];

const CI_DEPLOY_PATTERNS: ReadonlyArray<string> = [
  ".github/workflows/**",
  "Dockerfile",
  "Dockerfile.*",
  "*.dockerfile",
  "docker-compose*.yml",
  "docker-compose*.yaml",
  "*.tf",
  "**/k8s/**",
  "**/helm/**",
  "**/deploy/**",
];

const AUTH_PATH_PATTERN =
  /(?:^|[/._-])(auth|oauth|oidc|session|token|jwt|rbac|acl|permission|security|login)(?:[/._-]|$)/i;
const ENV_PATCH_PATTERN = patternOf((language) => language.envAccess, String.raw`\b`);
const GENERATED_MARKER_PATTERN =
  /Code generated .*DO NOT EDIT|GENERATED CODE - DO NOT MODIFY BY HAND|@generated\b/i;
const GENERATED_MARKER_MAX_HEADER_LINES = 5;
const HUNK_HEADER_PATTERN = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm;
const HUNK_LINE_START_PATTERN = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;
const PKG_DEP_LINE_PATTERN = /^([+-])\s*"([^"]+)"\s*:\s*"([^"]+)"/;
const PKG_SEMVER_MAJOR_PATTERN = /^[~^>=<]*(\d+)\.(?:\d+|x|\*)/;
const PKG_NON_SEMVER_SPEC_PATTERN =
  /^(?:workspace:|github:|git\+|https?:|file:|link:|npm:|catalog:|jsr:|latest$|next$|\*$)/;
const PKG_SECTION_OPEN_PATTERN = /^[+ ]\s*"([^"]+)"\s*:\s*\{/;
const PKG_DEP_SECTIONS = new Set([
  "dependencies",
  "devDependencies",
  "peerDependencies",
  "optionalDependencies",
]);
const PKG_NON_DEP_KEYS = new Set([
  "version",
  "repository",
  "homepage",
  "bugs",
  "funding",
  "packageManager",
  "license",
]);
const CARGO_HUNK_SECTION_PATTERN = /^@@ .* @@\s*\[([^\]]+)\]/;
const CARGO_SECTION_PATTERN = /^[+ ]\[([^\]]+)\]/;
const CARGO_DEP_SECTION_PATTERN = /(?:^|\.)(?:dev-|build-)?dependencies$/;
const CARGO_DEP_LINE_PATTERN = /^([+-])\s*([A-Za-z0-9_-]+)\s*=\s*(?:"|\{)/;
const MANIFESTS = collect((language) => language.manifests);

type SuspectedSecret = Extract<FactRiskSignal, { kind: "secret-suspect" }>["secret"];

const SECRET_DETECTORS: ReadonlyArray<{ secret: SuspectedSecret; pattern: RegExp }> = [
  { secret: "aws-access-key", pattern: /\bAKIA[0-9A-Z]{16}\b/ },
  {
    secret: "github-token",
    pattern: /\b(?:ghp_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{20,})\b/,
  },
  {
    secret: "private-key-header",
    pattern: /-----BEGIN (?:RSA |EC |DSA |OPENSSH )?PRIVATE KEY-----/,
  },
  {
    secret: "hardcoded-literal",
    pattern:
      /(?:api[_-]?key|secret[_-]?key|access[_-]?token|private[_-]?key)\s*[:=]\s*["'][A-Za-z0-9/+=_-]{16,}["']/i,
  },
];

type GitattrEffect = "gen+" | "gen-" | "ven+" | "ven-";

interface GitattributesRule {
  pattern: string;
  effect: GitattrEffect;
}

const GITATTR_MAP: ReadonlyMap<string, GitattrEffect> = new Map([
  ["linguist-generated", "gen+"],
  ["linguist-generated=true", "gen+"],
  ["-linguist-generated", "gen-"],
  ["linguist-generated=false", "gen-"],
  ["linguist-vendored", "ven+"],
  ["linguist-vendored=true", "ven+"],
  ["-linguist-vendored", "ven-"],
  ["linguist-vendored=false", "ven-"],
]);

function parseGitattributes(content: string | undefined): Array<GitattributesRule> {
  if (content === undefined) {
    return [];
  }
  const rules: Array<GitattributesRule> = [];
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.startsWith("#")) {
      continue;
    }
    const [pattern, ...attrs] = line.split(/\s+/);
    for (const attr of attrs) {
      const effect = GITATTR_MAP.get(attr);
      if (effect !== undefined) {
        rules.push({ pattern: pattern as string, effect });
      }
    }
  }
  return rules;
}

/** The glob of the line that marks the file as generated or, failing that, as vendored. */
function matchGitattributes(
  filePath: string,
  rules: ReadonlyArray<GitattributesRule>,
): string | undefined {
  let generated: string | undefined;
  let vendored: string | undefined;
  for (const rule of rules) {
    if (!matchGlob(filePath, rule.pattern)) {
      continue;
    }
    switch (rule.effect) {
      case "gen+":
        generated = rule.pattern;
        break;
      case "gen-":
        generated = undefined;
        break;
      case "ven+":
        vendored = rule.pattern;
        break;
      case "ven-":
        vendored = undefined;
        break;
    }
  }
  return generated ?? vendored;
}

function getAddedPatchLines(patch: string | undefined): Array<string> {
  if (patch === undefined) {
    return [];
  }
  return patch
    .split(/\r?\n/)
    .filter((line) => line.startsWith("+") && !line.startsWith("+++ "))
    .map((line) => line.slice(1));
}

function hasGeneratedMarker(file: PrFile): boolean {
  if (file.patch === undefined) {
    return false;
  }
  // Follow Go / linguist convention: only inspect comment lines in the first few lines of
  // the file so hand-written code or tests mentioning `@generated` are not excluded. A deleted
  // file has no new lines, so its old lines are the ones to read.
  const deleted = file.status === "deleted";
  const sideSign = deleted ? "-" : "+";
  let lineNumber = 0;
  for (const line of file.patch.split(/\r?\n/)) {
    const hunk = HUNK_LINE_START_PATTERN.exec(line);
    if (hunk !== null) {
      lineNumber = Number(deleted ? hunk[1] : hunk[2]);
      continue;
    }
    if (lineNumber === 0 || lineNumber > GENERATED_MARKER_MAX_HEADER_LINES) {
      continue;
    }
    if (line.startsWith(sideSign) || line.startsWith(" ")) {
      const content = line.slice(1);
      if (COMMENT_LINE_PATTERN.test(content) && GENERATED_MARKER_PATTERN.test(content)) {
        return true;
      }
      lineNumber += 1;
    }
  }
  return false;
}

/** The last matching rule decides: the built-in ones, then `.gitattributes`, then `ignore`. */
function findExclusion(
  file: PrFile,
  matchBuiltIn: (filePath: string) => GlobRuleMatch | undefined,
  gitattributesRules: ReadonlyArray<GitattributesRule>,
  matchIgnore: (filePath: string) => GlobRuleMatch | undefined,
): Exclusion | undefined {
  const listed = matchIgnore(file.path);
  if (listed?.negated === true) {
    return undefined;
  }
  // Ignoring a move for its new path alone would hide code that left the product.
  if (
    listed !== undefined &&
    (file.previousPath === undefined || matchIgnore(file.previousPath)?.negated === false)
  ) {
    return { source: "config", pattern: listed.pattern };
  }
  const attribute = matchGitattributes(file.path, gitattributesRules);
  if (attribute !== undefined) {
    return { source: "gitattributes", pattern: attribute };
  }
  const builtIn = matchBuiltIn(file.path);
  if (builtIn !== undefined) {
    return { source: "built-in", pattern: builtIn.pattern };
  }
  return hasGeneratedMarker(file) ? { source: "built-in" } : undefined;
}

function extractChangedLineRanges(patch: string | undefined): Array<LineRange> {
  if (patch === undefined) {
    return [];
  }
  const ranges: Array<LineRange> = [];
  for (const match of patch.matchAll(HUNK_HEADER_PATTERN)) {
    const start = Number(match[1]);
    const count = match[2] === undefined ? 1 : Number(match[2]);
    if (count > 0) {
      ranges.push({ start, end: start + count - 1 });
    }
  }
  return ranges;
}

function matchesAnyGlob(filePath: string, patterns: ReadonlyArray<string>): boolean {
  return patterns.some((pattern) => matchGlob(filePath, pattern));
}

interface PatchHunk {
  header: string;
  lines: Array<string>;
}

function splitPatchHunks(patch: string): Array<PatchHunk> {
  const hunks: Array<PatchHunk> = [];
  for (const line of patch.split(/\r?\n/)) {
    if (line.startsWith("@@ ")) {
      hunks.push({ header: line, lines: [] });
    } else {
      hunks.at(-1)?.lines.push(line);
    }
  }
  return hunks;
}

function extractCargoDependencyLines(hunks: ReadonlyArray<PatchHunk>): Array<string> {
  const depLines: Array<string> = [];
  for (const hunk of hunks) {
    const headerSection = CARGO_HUNK_SECTION_PATTERN.exec(hunk.header)?.[1];
    let inDepSection =
      headerSection !== undefined && CARGO_DEP_SECTION_PATTERN.test(headerSection.trim());
    for (const line of hunk.lines) {
      const sectionMatch = CARGO_SECTION_PATTERN.exec(line);
      if (sectionMatch !== null) {
        inDepSection = CARGO_DEP_SECTION_PATTERN.test((sectionMatch[1] as string).trim());
        continue;
      }
      if (inDepSection) {
        depLines.push(line);
      }
    }
  }
  return depLines;
}

function pushNewDependencyRisk(
  filePath: string,
  lines: ReadonlyArray<string>,
  lineRegex: RegExp,
  risks: Array<RiskDraft>,
): void {
  const removed = new Set<string>();
  const added = new Set<string>();
  for (const line of lines) {
    const match = lineRegex.exec(line);
    if (match === null) {
      continue;
    }
    const pkg = match[2] as string;
    if (match[1] === "-") {
      removed.add(pkg);
    } else {
      added.add(pkg);
    }
  }
  const newPackages = [...added].filter((pkg) => !removed.has(pkg)).sort();
  if (newPackages.length > 0) {
    risks.push({
      kind: "dependency-new",
      severity: "medium",
      path: filePath,
      packages: newPackages,
      evidence: [{ path: filePath }],
    });
  }
}

function detectDependencyRisks(file: PrFile, risks: Array<RiskDraft>): void {
  const manifest = MANIFESTS.find(({ path }) => matchGlob(file.path, path));
  if (file.patch === undefined || manifest?.reader === undefined) {
    return;
  }

  if (manifest.reader === "package-json") {
    const removedMajors = new Map<string, number>();
    const addedMajors = new Map<string, number>();
    for (const hunk of splitPatchHunks(file.patch)) {
      let inNonDepSection = false;
      for (const line of hunk.lines) {
        const sectionMatch = PKG_SECTION_OPEN_PATTERN.exec(line);
        if (sectionMatch !== null) {
          inNonDepSection = !PKG_DEP_SECTIONS.has(sectionMatch[1] as string);
          continue;
        }
        if (inNonDepSection) {
          continue;
        }
        const match = PKG_DEP_LINE_PATTERN.exec(line);
        if (match === null) {
          continue;
        }
        const sign = match[1];
        const pkg = match[2] as string;
        const spec = match[3] as string;
        if (PKG_NON_DEP_KEYS.has(pkg)) {
          continue;
        }
        const semverMatch = PKG_SEMVER_MAJOR_PATTERN.exec(spec);
        if (semverMatch === null && !PKG_NON_SEMVER_SPEC_PATTERN.test(spec)) {
          continue;
        }
        // Store NaN for non-semver specs so removedMajors.get(pkg) !== undefined distinguishes
        // updates from additions while `newMajor > oldMajor` stays false for non-numeric bumps.
        const major = semverMatch === null ? Number.NaN : Number(semverMatch[1]);
        if (sign === "-") {
          removedMajors.set(pkg, major);
        } else {
          addedMajors.set(pkg, major);
        }
      }
    }

    const newPackages: Array<string> = [];
    const majorBumps: Array<string> = [];
    for (const [pkg, newMajor] of addedMajors.entries()) {
      const oldMajor = removedMajors.get(pkg);
      if (oldMajor === undefined) {
        newPackages.push(pkg);
      } else if (newMajor > oldMajor) {
        majorBumps.push(pkg);
      }
    }

    if (newPackages.length > 0) {
      risks.push({
        kind: "dependency-new",
        severity: "medium",
        path: file.path,
        packages: newPackages.sort(),
        evidence: [{ path: file.path }],
      });
    }
    if (majorBumps.length > 0) {
      risks.push({
        kind: "dependency-major",
        severity: "high",
        path: file.path,
        packages: majorBumps.sort(),
        evidence: [{ path: file.path }],
      });
    }
    return;
  }

  if (manifest.reader === "cargo") {
    pushNewDependencyRisk(
      file.path,
      extractCargoDependencyLines(splitPatchHunks(file.patch)),
      CARGO_DEP_LINE_PATTERN,
      risks,
    );
    return;
  }

  pushNewDependencyRisk(file.path, file.patch.split(/\r?\n/), manifest.reader, risks);
}

function detectSecret(file: PrFile, risks: Array<RiskDraft>): void {
  const addedLines = getAddedPatchLines(file.patch);
  const secret = SECRET_DETECTORS.find((detector) =>
    addedLines.some((line) => detector.pattern.test(line)),
  )?.secret;
  if (secret !== undefined) {
    risks.push({
      kind: "secret-suspect",
      severity: "high",
      path: file.path,
      secret,
      evidence: [{ path: file.path }],
    });
  }
}

function detectFileRisks(
  file: PrFile,
  isIncluded: boolean,
  roles: FileRoles,
  authPaths: ReadonlyArray<string>,
  deletedImplementationsBySubject: ReadonlyMap<string, ReadonlyArray<string>>,
  risks: Array<RiskDraft>,
): void {
  detectDependencyRisks(file, risks);

  const isPlainFile = roles.isPlainPath(file.path);

  if (isPlainFile && matchesAnyGlob(file.path, DB_MIGRATION_PATTERNS)) {
    risks.push({
      kind: "db-migration",
      severity: "high",
      path: file.path,
      evidence: [{ path: file.path }],
    });
  }

  const addedLines = getAddedPatchLines(file.patch);
  if (
    isDotenvPath(file.path) ||
    (isPlainFile && addedLines.some((line) => ENV_PATCH_PATTERN.test(line)))
  ) {
    risks.push({
      kind: "config-env",
      severity: "medium",
      path: file.path,
      subject: "environment",
      evidence: [{ path: file.path }],
    });
  }

  const schemaChange = detectSchemaDefinitionChange(file, roles);
  if (schemaChange !== undefined) {
    risks.push(schemaChange);
  }

  if (
    matchesAnyGlob(file.path, authPaths) ||
    (isPlainFile &&
      AUTH_PATH_PATTERN.test(file.path.replaceAll("\\", "/")) &&
      !isCommentOnlyPatch(file.path, file.patch))
  ) {
    risks.push({
      kind: "auth-permission",
      severity: "high",
      path: file.path,
      evidence: [{ path: file.path }],
    });
  }

  if (isIncluded && file.status === "deleted" && roles.isTestCodePath(file.path)) {
    const implementations = deletedImplementationsBySubject.get(roles.fileSubject(file.path));
    risks.push({
      kind: "test-deletion",
      severity: implementations === undefined ? "high" : "low",
      path: file.path,
      deletedImplementations: [...(implementations ?? [])],
      evidence: [{ path: file.path }],
    });
  }
}

interface ClassifiedFile {
  file: PrFile;
  exclusion: Exclusion | undefined;
}

function collectDeletedImplementations(
  classified: ReadonlyArray<ClassifiedFile>,
  roles: FileRoles,
): Map<string, Array<string>> {
  const bySubject = new Map<string, Array<string>>();
  for (const { file, exclusion } of classified) {
    if (file.status !== "deleted" || exclusion !== undefined || !roles.isCodePath(file.path)) {
      continue;
    }
    const subject = roles.fileSubject(file.path);
    const paths = bySubject.get(subject);
    if (paths === undefined) {
      bySubject.set(subject, [file.path]);
    } else {
      paths.push(file.path);
    }
  }
  for (const paths of bySubject.values()) {
    paths.sort();
  }
  return bySubject;
}

function copyMeta({ number, title, body, url, author }: PullRequestMeta): PullRequestMeta {
  return {
    number,
    title,
    body,
    ...(url !== undefined ? { url } : {}),
    ...(author !== undefined ? { author } : {}),
  };
}

export function analyzePr(pr: PrData, options: AnalyzePrOptions = {}): Facts {
  const config = options.config ?? DEFAULT_STORYBOARD_CONFIG;
  const matchBuiltIn = createLastMatch(BUILT_IN_NOISE_PATTERNS.flat());
  const gitattributesRules = parseGitattributes(options.gitattributes);
  const matchIgnore = createLastMatch(config.ignore);
  const roles = createFileRoles(config.tests);

  const files: Array<FactFile> = [];
  const risks: Array<RiskDraft> = [];

  let includedFiles = 0;
  let excludedFiles = 0;
  let totalAdditions = 0;
  let totalDeletions = 0;
  let includedChangedLines = 0;
  let includedCodeLines = 0;
  let hasChangedTestFile = false;
  const includedCodePaths: Array<string> = [];
  const classified: Array<ClassifiedFile> = pr.files.map((file) => ({
    file,
    exclusion: findExclusion(file, matchBuiltIn, gitattributesRules, matchIgnore),
  }));
  const deletedImplementationsBySubject = collectDeletedImplementations(classified, roles);

  for (const { file, exclusion } of classified) {
    const classification = exclusion === undefined ? "included" : "noise";
    const changedLineRanges = extractChangedLineRanges(file.patch);

    files.push({
      path: file.path,
      status: file.status,
      ...(file.previousPath !== undefined ? { previousPath: file.previousPath } : {}),
      additions: file.additions,
      deletions: file.deletions,
      classification,
      ...(exclusion !== undefined ? { exclusion } : {}),
      changedLineRanges,
    });

    totalAdditions += file.additions;
    totalDeletions += file.deletions;

    if (classification === "included") {
      includedFiles += 1;
      includedChangedLines += file.additions + file.deletions;
      if (roles.isTestCodePath(file.path)) {
        hasChangedTestFile = true;
      } else if (roles.isCodePath(file.path) && !mayHoldInlineTests(file.path)) {
        includedCodeLines += file.additions + file.deletions;
        includedCodePaths.push(file.path);
      }
    } else {
      excludedFiles += 1;
    }

    detectSecret(file, risks);
    if (exclusion?.source !== "config") {
      detectFileRisks(
        file,
        classification === "included",
        roles,
        config.risk.authPaths,
        deletedImplementationsBySubject,
        risks,
      );
    }
  }

  if (includedCodeLines >= TEST_INSUFFICIENT_LINE_THRESHOLD && !hasChangedTestFile) {
    risks.push({
      kind: "test-insufficient",
      severity: "medium",
      changedLines: includedCodeLines,
      evidence: includedCodePaths.sort().map((filePath) => ({ path: filePath })),
    });
  }

  const ciDeployPaths = classified
    .filter(({ exclusion }) => exclusion?.source !== "config")
    .map(({ file }) => file.path)
    .filter(
      (filePath) => roles.isPlainPath(filePath) && matchesAnyGlob(filePath, CI_DEPLOY_PATTERNS),
    )
    .sort();
  if (ciDeployPaths.length > 0) {
    risks.push({
      kind: "ci-deploy",
      severity: "high",
      evidence: ciDeployPaths.map((filePath) => ({ path: filePath })),
    });
  }

  const sortedRisks = orderRisks(risks.concat(detectVerificationChanges(classified, roles))).map(
    classifyRisk,
  );

  // The head listing may be missing or truncated, so the PR's own surviving files are added to it.
  const pathsAtHead = new Set(pr.headFiles);
  for (const file of pr.files) {
    if (file.status !== "deleted") {
      pathsAtHead.add(file.path);
    }
  }
  const verificationFiles = [...pathsAtHead].filter(roles.isCollectedTestPath).sort();

  return {
    schemaVersion: SCHEMA_VERSION,
    change: {
      repo: pr.repo,
      baseSha: pr.baseSha,
      headSha: pr.headSha,
      ...(pr.pullRequest !== undefined ? { pullRequest: copyMeta(pr.pullRequest) } : {}),
    },
    files,
    verificationFiles,
    risks: sortedRisks,
    coverage: { unjudged: findUnjudged(files, roles), repository: { depth: "patch-only" } },
    stats: {
      totalFiles: files.length,
      includedFiles,
      excludedFiles,
      totalAdditions,
      totalDeletions,
      truncated: includedChangedLines > config.limits.maxChangedLines,
    },
  };
}
