function normalizePath(value: string): string {
  return value.replaceAll("\\", "/").replace(/^(?:\.\/|\/)+/, "");
}

function escapeRegexChar(char: string): string {
  return /[.+^${}()|[\]\\]/.test(char) ? `\\${char}` : char;
}

function compileGlob(pattern: string): RegExp {
  let regex = "^";
  let i = 0;
  while (i < pattern.length) {
    if (pattern.startsWith("**/", i)) {
      regex += "(?:.*/)?";
      i += 3;
      continue;
    }
    if (pattern.startsWith("/**", i)) {
      // A trailing `dir/**` matches what is inside `dir`, never a file named `dir`.
      regex += i + 3 === pattern.length ? "/.*" : "(?:/.*)?";
      i += 3;
      continue;
    }
    if (pattern.startsWith("**", i)) {
      regex += ".*";
      i += 2;
      continue;
    }
    const ch = pattern[i];
    if (ch === undefined) break;
    if (ch === "*") {
      regex += "[^/]*";
    } else if (ch === "?") {
      regex += "[^/]";
    } else {
      regex += escapeRegexChar(ch);
    }
    i += 1;
  }
  regex += "$";
  return new RegExp(regex);
}

function baseNameOf(normalizedPath: string): string {
  return normalizedPath.slice(normalizedPath.lastIndexOf("/") + 1) || normalizedPath;
}

export function matchGlob(filePath: string, rawPattern: string): boolean {
  const normalizedPath = normalizePath(filePath);
  const normalizedPattern = normalizePath(rawPattern.trim());
  if (normalizedPattern.length === 0) {
    return false;
  }
  const hasSlash = normalizedPattern.includes("/");
  const target = hasSlash ? normalizedPath : baseNameOf(normalizedPath);
  return compileGlob(normalizedPattern).test(target);
}

function compileAlternation(patterns: ReadonlyArray<string>, flags: string): RegExp | undefined {
  return patterns.length === 0
    ? undefined
    : new RegExp(patterns.map((pattern) => compileGlob(pattern).source).join("|"), flags);
}

/**
 * Matches like `patterns.some((pattern) => matchGlob(path, pattern))`, compiled once into two
 * regular expressions (full-path and base-name patterns) for sets checked on every changed file.
 * `ignoreCase` is for sets such as file extensions, where `README.MD` means the same as `README.md`.
 */
export function createGlobMatcher(
  patterns: ReadonlyArray<string>,
  { ignoreCase = false }: { ignoreCase?: boolean } = {},
): (filePath: string) => boolean {
  const flags = ignoreCase ? "i" : "";
  const normalized = patterns
    .map((pattern) => normalizePath(pattern.trim()))
    .filter((pattern) => pattern.length > 0);
  const pathPattern = compileAlternation(
    normalized.filter((pattern) => pattern.includes("/")),
    flags,
  );
  const baseNamePattern = compileAlternation(
    normalized.filter((pattern) => !pattern.includes("/")),
    flags,
  );
  return (filePath) => {
    const normalizedPath = normalizePath(filePath);
    return (
      pathPattern?.test(normalizedPath) === true ||
      baseNamePattern?.test(baseNameOf(normalizedPath)) === true
    );
  };
}

export interface GlobRuleMatch {
  /** The rule as the list writes it. */
  pattern: string;
  /** Whether the rule starts with `!`, which undoes the rules before it. */
  negated: boolean;
}

/**
 * Finds the last rule of an ordered list that matches a path, as `.gitignore` reads its lines: a
 * rule that starts with `!` undoes the ones before it, and `dir/` covers everything inside `dir`.
 */
export function createLastMatch(
  rules: ReadonlyArray<string>,
): (filePath: string) => GlobRuleMatch | undefined {
  const compiled = rules
    .map((rule) => {
      const pattern = rule.trim();
      const negated = pattern.startsWith("!");
      const glob = negated ? pattern.slice(1) : pattern;
      return {
        match: { pattern, negated },
        matches: createGlobMatcher([glob.endsWith("/") ? `${glob}**` : glob]),
      };
    })
    .reverse();
  return (filePath) => compiled.find(({ matches }) => matches(filePath))?.match;
}
