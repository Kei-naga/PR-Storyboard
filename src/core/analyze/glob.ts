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
      regex += "(?:/.*)?";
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

export function matchGlob(filePath: string, rawPattern: string): boolean {
  const normalizedPath = normalizePath(filePath);
  const normalizedPattern = normalizePath(rawPattern.trim());
  if (normalizedPattern.length === 0) {
    return false;
  }
  const hasSlash = normalizedPattern.includes("/");
  const target = hasSlash
    ? normalizedPath
    : normalizedPath.slice(normalizedPath.lastIndexOf("/") + 1) || normalizedPath;
  return compileGlob(normalizedPattern).test(target);
}
