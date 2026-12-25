const HEREDOC =
  /(?<!<)<<-?[ \t]*(['"]?)([\w-]+)\1([^\n]*)\n(?:[\s\S]*?\n)?[ \t]*\2[ \t\r]*(?=\n|\)|$)/g;
const POWERSHELL_HERE_STRING = /@(['"])[ \t]*\r?\n[\s\S]*?\n\1@/g;
const ESCAPE_QUOTE_OR_COMMENT =
  /\\(?:\r\n|[\s\S])|'[^']*'|"((?:[^"\\]|\\[\s\S])*)"|(?<=^|[\s;])#[^\n]*/g;
const PR_CREATE =
  /(?:^|[;&|(){`\n])\s*(?:(?:\w+=\S*|\$\w+\s*=|then|do|else|if|!|time|env|command)\s+)*gh(?:\.exe)?\s+pr\s+create(?![\w-])/;

/**
 * Whether a Bash or PowerShell command line runs `gh pr create`, rather than naming it in an
 * argument, a comment or a heredoc. Not a shell parser: a wrong answer only adds or loses a
 * suggestion, so the rarer spellings are not worth one.
 */
export function runsGhPrCreate(commandLine: string): boolean {
  // `"$(...)"` runs its content although it is quoted.
  const substitutions: Array<string> = [];
  const code = commandLine
    .replace(HEREDOC, "$3\n")
    .replace(POWERSHELL_HERE_STRING, "_")
    .replace(ESCAPE_QUOTE_OR_COMMENT, (text, doubleQuoted: string | undefined) => {
      if (text.startsWith("#")) return "";
      if (text === "\\\n" || text === "\\\r\n") return " ";
      for (const [, body = ""] of (doubleQuoted ?? "").matchAll(/(?<!\\)\$\(([^)]*)/g)) {
        substitutions.push(body);
      }
      return "_";
    });
  return [code, ...substitutions].some((part) => PR_CREATE.test(part));
}
