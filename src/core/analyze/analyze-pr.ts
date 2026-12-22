import {
  type FactFile,
  type Facts,
  type LineRange,
  type PrData,
  type PrFile,
  SCHEMA_VERSION,
} from "../schemas/index.js";
import { DEFAULT_STORYBOARD_CONFIG, type StoryboardConfig } from "./config.js";
import {
  classifyRisk,
  detectSchemaDefinitionChange,
  type RiskDraft,
} from "./constraint-signals.js";
import {
  COMMENT_LINE_PATTERN,
  fileSubject,
  isCodePath,
  isCollectedTestPath,
  isCommentOnlyPatch,
  isDocPath,
  isDotenvPath,
  isTestCodePath,
  isTestPath,
  mayHoldInlineTests,
  SNAPSHOT_PATH_PATTERNS,
} from "./file-roles.js";
import { matchGlob } from "./glob.js";
import { detectVerificationChanges } from "./verification-changes.js";

export interface AnalyzePrOptions {
  gitattributes?: string;
  config?: StoryboardConfig;
}

const TEST_INSUFFICIENT_LINE_THRESHOLD = 50;

const BUILTIN_NOISE_RULES: ReadonlyArray<{ reason: string; patterns: ReadonlyArray<string> }> = [
  {
    reason: "lockfile",
    patterns: [
      "package-lock.json",
      "yarn.lock",
      "pnpm-lock.yaml",
      "npm-shrinkwrap.json",
      "Cargo.lock",
      "Gemfile.lock",
      "go.sum",
      "poetry.lock",
      "uv.lock",
      "composer.lock",
      "Pipfile.lock",
    ],
  },
  { reason: "snapshot", patterns: SNAPSHOT_PATH_PATTERNS },
  { reason: "mock", patterns: ["**/__mocks__/**", "*.mock.*", "*.mocks.dart"] },
  { reason: "fixture", patterns: ["**/fixtures/**", "**/__fixtures__/**"] },
  {
    reason: "generated-path",
    patterns: [
      "**/__generated__/**",
      "**/generated/**",
      "**/vendor/**",
      "**/dist/**",
      "*.min.js",
      "*.min.css",
    ],
  },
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
const ENV_PATCH_PATTERN = /\b(?:process\.env|import\.meta\.env|os\.Getenv|os\.environ|ENV\[)/;
const GENERATED_MARKER_PATTERN = /Code generated .*DO NOT EDIT|@generated\b/i;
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
const NON_JS_DEP_PATTERNS: ReadonlyArray<{ pattern: string; lineRegex: RegExp }> = [
  { pattern: "go.mod", lineRegex: /^([+-])\s*(?:require\s+)?([A-Za-z0-9._/-]+)\s+v\d+\./ },
  { pattern: "pyproject.toml", lineRegex: /^([+-])\s*"([A-Za-z0-9_.-]+)\s*(?:==|>=|<=|~=|!=|>|<)/ },
  {
    pattern: "requirements*.txt",
    lineRegex: /^([+-])\s*([A-Za-z0-9_.-]+)\s*(?:==|>=|<=|~=|!=|>|<)/,
  },
];

const SECRET_DETECTORS: ReadonlyArray<{ label: string; pattern: RegExp }> = [
  { label: "Possible AWS access key detected", pattern: /\bAKIA[0-9A-Z]{16}\b/ },
  {
    label: "Possible GitHub token detected",
    pattern: /\b(?:ghp_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{20,})\b/,
  },
  {
    label: "Private key header detected",
    pattern: /-----BEGIN (?:RSA |EC |DSA |OPENSSH )?PRIVATE KEY-----/,
  },
  {
    label: "Possible hardcoded secret literal detected",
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

function evaluateGitattributes(
  filePath: string,
  rules: ReadonlyArray<GitattributesRule>,
): string | undefined {
  let generated = false;
  let vendored = false;
  for (const rule of rules) {
    if (!matchGlob(filePath, rule.pattern)) {
      continue;
    }
    switch (rule.effect) {
      case "gen+":
        generated = true;
        break;
      case "gen-":
        generated = false;
        break;
      case "ven+":
        vendored = true;
        break;
      case "ven-":
        vendored = false;
        break;
    }
  }
  if (generated) {
    return "gitattributes:linguist-generated";
  }
  if (vendored) {
    return "gitattributes:linguist-vendored";
  }
  return undefined;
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

function detectGeneratedMarkerReason(file: PrFile): string | undefined {
  if (file.patch === undefined) {
    return undefined;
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
        return "generated-marker";
      }
      lineNumber += 1;
    }
  }
  return undefined;
}

function detectNoiseReason(
  file: PrFile,
  gitattributesRules: ReadonlyArray<GitattributesRule>,
  extraNoisePatterns: ReadonlyArray<string>,
): string | undefined {
  if (extraNoisePatterns.some((pattern) => matchGlob(file.path, pattern))) {
    return "config:noise.extra";
  }
  const attrReason = evaluateGitattributes(file.path, gitattributesRules);
  if (attrReason !== undefined) {
    return attrReason;
  }
  for (const rule of BUILTIN_NOISE_RULES) {
    if (rule.patterns.some((pattern) => matchGlob(file.path, pattern))) {
      return rule.reason;
    }
  }
  return detectGeneratedMarkerReason(file);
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
      title: `New dependency added in ${filePath}`,
      detail: `Added: ${newPackages.join(", ")}`,
      evidence: [{ path: filePath }],
    });
  }
}

function detectDependencyRisks(file: PrFile, risks: Array<RiskDraft>): void {
  if (file.patch === undefined) {
    return;
  }

  if (matchGlob(file.path, "package.json")) {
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
        title: `New dependency added in ${file.path}`,
        detail: `Added: ${newPackages.sort().join(", ")}`,
        evidence: [{ path: file.path }],
      });
    }
    if (majorBumps.length > 0) {
      risks.push({
        kind: "dependency-major",
        severity: "high",
        title: `Major dependency upgrade in ${file.path}`,
        detail: `Upgraded: ${majorBumps.sort().join(", ")}`,
        evidence: [{ path: file.path }],
      });
    }
    return;
  }

  if (matchGlob(file.path, "Cargo.toml")) {
    pushNewDependencyRisk(
      file.path,
      extractCargoDependencyLines(splitPatchHunks(file.patch)),
      CARGO_DEP_LINE_PATTERN,
      risks,
    );
    return;
  }

  const lines = file.patch.split(/\r?\n/);
  for (const manifest of NON_JS_DEP_PATTERNS) {
    if (!matchGlob(file.path, manifest.pattern)) {
      continue;
    }
    pushNewDependencyRisk(file.path, lines, manifest.lineRegex, risks);
    return;
  }
}

const isPlainPath = (filePath: string): boolean => !isTestPath(filePath) && !isDocPath(filePath);

function detectFileRisks(
  file: PrFile,
  isIncluded: boolean,
  authPaths: ReadonlyArray<string>,
  deletedImplementationsBySubject: ReadonlyMap<string, ReadonlyArray<string>>,
  risks: Array<RiskDraft>,
): void {
  detectDependencyRisks(file, risks);

  const isPlainFile = isPlainPath(file.path);

  if (isPlainFile && matchesAnyGlob(file.path, DB_MIGRATION_PATTERNS)) {
    risks.push({
      kind: "db-migration",
      severity: "high",
      title: `Database migration or schema changed: ${file.path}`,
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
      title: `Environment or configuration changed: ${file.path}`,
      evidence: [{ path: file.path }],
    });
  }

  const schemaChange = detectSchemaDefinitionChange(file);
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
      title: `Authentication or permission path changed: ${file.path}`,
      evidence: [{ path: file.path }],
    });
  }

  if (isIncluded && file.status === "deleted" && isTestCodePath(file.path)) {
    const implementations = deletedImplementationsBySubject.get(fileSubject(file.path));
    risks.push({
      kind: "test-deletion",
      severity: implementations === undefined ? "high" : "low",
      title: `Test file deleted: ${file.path}`,
      ...(implementations === undefined
        ? {}
        : { detail: `Implementation also deleted: ${implementations.join(", ")}` }),
      evidence: [{ path: file.path }],
    });
  }

  const secretLabel = SECRET_DETECTORS.find((detector) =>
    addedLines.some((line) => detector.pattern.test(line)),
  )?.label;
  if (secretLabel !== undefined) {
    risks.push({
      kind: "secret-suspect",
      severity: "high",
      title: `${secretLabel} in ${file.path}`,
      detail: secretLabel,
      evidence: [{ path: file.path }],
    });
  }
}

interface ClassifiedFile {
  file: PrFile;
  exclusionReason: string | undefined;
}

function collectDeletedImplementations(
  classified: ReadonlyArray<ClassifiedFile>,
): Map<string, Array<string>> {
  const bySubject = new Map<string, Array<string>>();
  for (const { file, exclusionReason } of classified) {
    if (file.status !== "deleted" || exclusionReason !== undefined || !isCodePath(file.path)) {
      continue;
    }
    const subject = fileSubject(file.path);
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

export function analyzePr(pr: PrData, options: AnalyzePrOptions = {}): Facts {
  const config = options.config ?? DEFAULT_STORYBOARD_CONFIG;
  const gitattributesRules = parseGitattributes(options.gitattributes);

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
    exclusionReason: detectNoiseReason(file, gitattributesRules, config.noise.extra),
  }));
  const deletedImplementationsBySubject = collectDeletedImplementations(classified);

  for (const { file, exclusionReason } of classified) {
    const classification = exclusionReason === undefined ? "included" : "noise";
    const changedLineRanges = extractChangedLineRanges(file.patch);

    files.push({
      path: file.path,
      status: file.status,
      ...(file.previousPath !== undefined ? { previousPath: file.previousPath } : {}),
      additions: file.additions,
      deletions: file.deletions,
      classification,
      ...(exclusionReason !== undefined ? { exclusionReason } : {}),
      changedLineRanges,
    });

    totalAdditions += file.additions;
    totalDeletions += file.deletions;

    if (classification === "included") {
      includedFiles += 1;
      includedChangedLines += file.additions + file.deletions;
      if (isTestCodePath(file.path)) {
        hasChangedTestFile = true;
      } else if (isCodePath(file.path) && !mayHoldInlineTests(file.path)) {
        includedCodeLines += file.additions + file.deletions;
        includedCodePaths.push(file.path);
      }
    } else {
      excludedFiles += 1;
    }

    detectFileRisks(
      file,
      classification === "included",
      config.risk.authPaths,
      deletedImplementationsBySubject,
      risks,
    );
  }

  if (includedCodeLines >= TEST_INSUFFICIENT_LINE_THRESHOLD && !hasChangedTestFile) {
    risks.push({
      kind: "test-insufficient",
      severity: "medium",
      title: `Large code change (${includedCodeLines} lines) without test updates`,
      evidence: includedCodePaths.sort().map((filePath) => ({ path: filePath })),
    });
  }

  const ciDeployPaths = pr.files
    .map((file) => file.path)
    .filter((filePath) => isPlainPath(filePath) && matchesAnyGlob(filePath, CI_DEPLOY_PATTERNS))
    .sort();
  if (ciDeployPaths.length > 0) {
    const count = ciDeployPaths.length === 1 ? "1 file" : `${ciDeployPaths.length} files`;
    risks.push({
      kind: "ci-deploy",
      severity: "high",
      title: `CI or deployment configuration changed (${count})`,
      evidence: ciDeployPaths.map((filePath) => ({ path: filePath })),
    });
  }

  // Use default Array.prototype.sort() on titles (ECMAScript UTF-16 code-unit order)
  // rather than localeCompare so risk ordering is identical across ICU builds.
  const riskByTitle = new Map(
    risks.concat(detectVerificationChanges(classified)).map((risk) => [risk.title, risk]),
  );
  const sortedRisks = [...riskByTitle.keys()]
    .sort()
    .map((title) => classifyRisk(riskByTitle.get(title) as RiskDraft));

  // The head listing may be missing or truncated, so the PR's own surviving files are added to it.
  const pathsAtHead = new Set(pr.headFiles);
  for (const file of pr.files) {
    if (file.status !== "deleted") {
      pathsAtHead.add(file.path);
    }
  }
  const verificationFiles = [...pathsAtHead].filter(isCollectedTestPath).sort();

  return {
    schemaVersion: SCHEMA_VERSION,
    pr: {
      repo: pr.repo,
      number: pr.number,
      title: pr.title,
      body: pr.body,
      ...(pr.url !== undefined ? { url: pr.url } : {}),
      ...(pr.author !== undefined ? { author: pr.author } : {}),
      baseSha: pr.baseSha,
      headSha: pr.headSha,
    },
    files,
    verificationFiles,
    risks: sortedRisks,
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
