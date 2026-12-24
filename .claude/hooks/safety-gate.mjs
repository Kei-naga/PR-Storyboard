#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pushReadiness } from "../../scripts/agy-review-state.mjs";

const HARNESS_ADR = "docs/adr/0012-agent-harness.md";
const ORACLE_ADR = "docs/adr/0011-oracle-first-development.md";
const REVIEW_ADR = "docs/adr/0014-pre-pr-cross-model-review.md";

const FILE_TOOLS = new Set(["Edit", "Write", "NotebookEdit"]);
const SHELL_TOOLS = { Bash: "bash", PowerShell: "powershell" };
// Wrappers that run the command after them, with the flags of theirs that take a value.
const COMMAND_PREFIXES = {
  sudo: ["-u", "-g", "-C", "-h", "-p", "-r", "-t", "-U", "-D", "--user", "--group", "--chdir"],
  env: ["-u", "-C", "--unset", "--chdir"],
  exec: ["-a"],
  command: [],
  nohup: [],
  time: [],
};
const NULL_SINKS = new Set(["/dev/null", "$null", "nul"]);
// Placeholders inside a word: a `$` the shell keeps as text, and the value of an expansion the
// gate cannot know (command substitution, a variable set outside the command).
const LITERAL_DOLLAR = "\u0001";
const UNKNOWN = "\u0000";

function blocked(problem, fix, see = HARNESS_ADR) {
  return { decision: "deny", reason: `Blocked: ${problem}\nFix: ${fix}\nSee: ${see}` };
}

function needsApproval(problem, fix, see) {
  return { decision: "ask", reason: `Needs approval: ${problem}\nFix: ${fix}\nSee: ${see}` };
}

function strongest(verdicts) {
  return (
    verdicts.find((v) => v?.decision === "deny") ?? verdicts.find((v) => v?.decision === "ask")
  );
}

// ---------- protected paths: the settings.json ask list is the single source ----------

function globToRegExp(glob) {
  let source = "";
  for (let i = 0; i < glob.length; i++) {
    const ch = glob[i];
    if (ch === "*" && glob[i + 1] === "*") {
      const atEnd = i + 2 === glob.length;
      source += atEnd ? ".*" : "(?:.*/)?";
      i += atEnd ? 1 : 2;
    } else if (ch === "*") {
      source += "[^/]*";
    } else if (ch === "?") {
      source += "[^/]";
    } else {
      source += ch.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    }
  }
  return new RegExp(`^${source.replace(/\/\.\*$/, "(?:/.*)?")}$`);
}

function loadProtectedPaths(projectDir, warn) {
  const settingsPath = path.join(projectDir, ".claude", "settings.json");
  let ask = [];
  try {
    ask = JSON.parse(readFileSync(settingsPath, "utf8")).permissions?.ask;
  } catch (error) {
    warn(
      `safety-gate: cannot read ${settingsPath} (${error.message}); protected paths are not enforced.`,
    );
    return [];
  }
  return (Array.isArray(ask) ? ask : []).flatMap((rule) => {
    const glob = /^Edit\(\/(.+)\)$/.exec(rule)?.[1];
    return glob === undefined
      ? []
      : [{ glob, regex: globToRegExp(glob), literalPrefix: glob.split(/[*?]/)[0] }];
  });
}

function protectedEntry(rel, protectedPaths) {
  return protectedPaths.find(
    ({ regex, literalPrefix }) => regex.test(rel) || literalPrefix.startsWith(`${rel}/`),
  );
}

function isCredentialFile(filePath) {
  const name = path.basename(filePath).toLowerCase();
  if (/^\.env(\..+)?$/.test(name)) return !/^\.env\.(example|sample|template)$/.test(name);
  return /\.(pem|key|p12|pfx)$/.test(name) || /^id_(rsa|dsa|ecdsa|ed25519)$/.test(name);
}

function writeVerdict(absPath, ctx) {
  const shown = (relativeTo(absPath, ctx.projectDir) ?? absPath).replaceAll(UNKNOWN, "$?");
  if (isCredentialFile(absPath)) {
    return blocked(
      `${shown} holds credentials.`,
      "Leave credential files to the user. Document placeholders in .env.example instead.",
    );
  }
  if (absPath.includes(UNKNOWN)) return undefined;
  const root = enclosingCheckout(path.dirname(absPath), ctx.projectDir);
  const rel = root === null ? null : relativeTo(absPath, root);
  if (rel === null) return undefined;
  const entry = protectedEntry(rel, ctx.protectedPaths);
  if (entry === undefined) return undefined;
  if (entry.glob.startsWith("oracles/")) {
    return needsApproval(
      `${shown} holds laws the maintainers approved.`,
      "Change production code until the oracle passes. To change a law, propose it to a maintainer instead of editing it.",
      ORACLE_ADR,
    );
  }
  return needsApproval(
    `${shown} sets the quality bar (harness, lint, type, test, or CI settings).`,
    "Fix the code, not the config. Make the change pass the existing checks; edit this file only when the user asked for it.",
    HARNESS_ADR,
  );
}

// ---------- paths ----------

function relativeTo(absPath, dir) {
  const rel = path.relative(dir, absPath);
  if (rel.startsWith("..") || path.isAbsolute(rel)) return null;
  return rel.split(path.sep).join("/");
}

// The ask list names paths from a checkout's root. A git worktree under the project (the desktop
// app puts sessions in .claude/worktrees/<name>/) is a checkout of its own, so a path in it is
// judged from the worktree's root, not as a file under the project's .claude/.
function enclosingCheckout(dir, projectDir) {
  if (!isAncestorOrSelf(projectDir, dir)) return null;
  for (let d = dir; path.relative(projectDir, d) !== ""; d = path.dirname(d)) {
    if (existsSync(path.join(d, ".git"))) return d;
  }
  return projectDir;
}

// Git Bash writes C:\x as /c/x; Node on Windows would read that as C:\c\x.
function fromMsysPath(p) {
  return process.platform === "win32" ? p.replace(/^\/([a-zA-Z])(?=$|\/)/, "$1:") : p;
}

function resolveShellPath(word, ctx) {
  return path.resolve(ctx.cwd, fromMsysPath(word.replace(/^~(?=$|[\\/])/, ctx.homeDir)));
}

function isAncestorOrSelf(dir, target) {
  const rel = path.relative(dir, target);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

// A whole-directory glob (`*`, `.*`, `*.*`) removes everything in its parent.
function removalRoot(word, ctx) {
  const parts = word.split(/[\\/]/);
  const globAt = parts.findIndex((part) => /[*?[]/.test(part));
  if (globAt === -1) return resolveShellPath(word, ctx);
  if (!/^(\*|\.\*|\*\.\*)$/.test(parts[globAt] ?? "")) return null;
  return resolveShellPath(parts.slice(0, globAt).join("/") || ".", ctx);
}

function isDangerousRemoval(word, ctx) {
  if (word.includes(UNKNOWN)) return false;
  const target = removalRoot(word, ctx);
  if (target === null) return false;
  return (
    path.parse(target).root === target ||
    path.relative(target, ctx.homeDir) === "" ||
    ctx.checkouts.some(
      (root) => isAncestorOrSelf(target, root) || isAncestorOrSelf(path.join(root, ".git"), target),
    )
  );
}

// ---------- shell parsing ----------

// Returns the index of the newline that ends the last delimiter line, so heredoc text
// (commit messages, file bodies) is never read as commands.
function skipHeredocBodies(command, newlineAt, delimiters) {
  let pos = newlineAt;
  for (const delimiter of delimiters) {
    while (pos < command.length) {
      const nl = command.indexOf("\n", pos + 1);
      const end = nl === -1 ? command.length : nl;
      const line = command.slice(pos + 1, end).replace(/\r$/, "");
      pos = end;
      if (line.replace(/^\t+/, "") === delimiter) break;
    }
  }
  return pos;
}

// Index of the `)` that closes the command substitution opened at `open`, skipping quoted and
// escaped parentheses; the end of the text if it never closes.
function substitutionEnd(text, open, escapeChar) {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    const ch = text[i];
    if (ch === escapeChar) i++;
    else if (ch === "'") {
      const close = text.indexOf("'", i + 1);
      i = close === -1 ? text.length : close;
    } else if (ch === '"') i = doubleQuoteEnd(text, i, escapeChar);
    else if (ch === "(") depth++;
    else if (ch === ")" && --depth === 0) return i;
  }
  return text.length;
}

function doubleQuoteEnd(text, open, escapeChar) {
  for (let i = open + 1; i < text.length; i++) {
    if (text[i] === escapeChar) i++;
    else if (text[i] === "$" && text[i + 1] === "(") i = substitutionEnd(text, i + 1, escapeChar);
    else if (text[i] === '"') return i;
  }
  return text.length;
}

// Returns the tokens of the command line and the command lines run inside its `$(...)`.
function tokenize(command, shell) {
  const ps = shell === "powershell";
  const escapeChar = ps ? "`" : "\\";
  const tokens = [];
  const substitutions = [];
  const heredocs = [];
  let word = null;
  let quote = null;
  const flush = () => {
    if (word !== null) tokens.push({ type: "word", value: word });
    word = null;
  };
  const literal = (text) => text.replaceAll("$", LITERAL_DOLLAR);
  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    if (quote !== "'" && ch === "$" && command[i + 1] === "(") {
      // Keep a command substitution in its word, so `D=$(mktemp -d)` stays one assignment, and
      // judge the commands inside it on their own.
      const end = substitutionEnd(command, i + 1, escapeChar);
      substitutions.push(command.slice(i + 2, end));
      word = (word ?? "") + command.slice(i, end + 1);
      i = end;
    } else if (quote !== null) {
      if (ch === quote) quote = null;
      else if (
        ch === escapeChar &&
        quote === '"' &&
        i + 1 < command.length &&
        (ps || '$`"\\\n'.includes(command[i + 1]))
      )
        word += literal(command[++i]);
      else word += quote === "'" ? literal(ch) : ch;
    } else if (ps && ch === "@" && /^['"]\r?\n/.test(command.slice(i + 1, i + 4))) {
      const end = command.indexOf(`\n${command[i + 1]}@`, i + 2);
      const stop = end === -1 ? command.length : end;
      const body = command.slice(i + 2, stop).replace(/^\r?\n/, "");
      word = (word ?? "") + (command[i + 1] === "'" ? literal(body) : body);
      i = end === -1 ? command.length : end + 2;
    } else if (ch === "'" || ch === '"') {
      quote = ch;
      word ??= "";
    } else if (ch === escapeChar && i + 1 < command.length) {
      word = (word ?? "") + literal(command[++i]);
    } else if (ch === ">") {
      if (word !== null && /^(\d+|&)$/.test(word)) word = null;
      flush();
      if (command[i + 1] === ">" || command[i + 1] === "|") i++;
      if (command[i + 1] === "&") {
        i++;
        tokens.push({ type: "dup" });
      } else {
        tokens.push({ type: "redirect" });
      }
    } else if (ch === "&" && command[i + 1] === ">") {
      flush();
      word = "&";
    } else if (!ps && ch === "<" && command[i + 1] === "<" && command[i + 2] !== "<") {
      flush();
      const delimiter = /^-?[ \t]*(['"]?)([^\s'";|&<>]+)\1/.exec(command.slice(i + 2));
      if (delimiter !== null) {
        heredocs.push(delimiter[2]);
        i += 1 + delimiter[0].length;
      }
    } else if (ch === "<") {
      flush();
      tokens.push({ type: "input" });
    } else if (ch === "\n" && heredocs.length > 0) {
      flush();
      tokens.push({ type: "sep" });
      i = skipHeredocBodies(command, i, heredocs.splice(0));
    } else if (ch === ";" || ch === "|" || ch === "&" || ch === "\n") {
      flush();
      tokens.push({ type: "sep" });
    } else if (/\s/.test(ch)) {
      flush();
    } else {
      word = (word ?? "") + ch;
    }
  }
  flush();
  return { tokens, substitutions };
}

// ---------- variables ----------

const BASH_DECLARE = new Set(["export", "declare", "local", "readonly", "typeset"]);

function lookup(name, vars, ctx) {
  if (ctx.shell === "powershell") {
    const key = name.toLowerCase();
    if (vars.has(key)) return vars.get(key);
    if (["home", "env:home", "env:userprofile"].includes(key)) return ctx.homeDir;
    if (key === "pwd") return ctx.cwd;
    if (key === "null") return "$null";
    return key.startsWith("env:") ? envValue(name.slice(4), ctx) : UNKNOWN;
  }
  if (vars.has(name)) return vars.get(name);
  if (name === "HOME") return ctx.homeDir;
  if (name === "PWD") return ctx.cwd;
  // `$_` is the shell's last argument, not the `_` the hook process inherited.
  return name === "_" ? UNKNOWN : envValue(name, ctx);
}

function envValue(name, ctx) {
  const value = ctx.env[name];
  return typeof value === "string" ? value : UNKNOWN;
}

// Expands `$NAME`, `${NAME}`, and PowerShell `$env:NAME` the way the shell would. An expansion
// the gate cannot know becomes UNKNOWN, so a path built from it is never judged by a guess.
function expandWord(word, vars, ctx) {
  const ps = ctx.shell === "powershell";
  const name = ps ? /^(?:\{((?:env:)?\w+)\}|((?:env:)?\w+))/i : /^(?:\{(\w+)\}|([A-Za-z_]\w*))/;
  let out = "";
  for (let i = 0; i < word.length; i++) {
    if (word[i] !== "$") {
      out += word[i];
      continue;
    }
    const rest = word.slice(i + 1);
    const match = name.exec(rest);
    if (match !== null) {
      out += lookup(match[1] ?? match[2], vars, ctx);
      i += match[0].length;
    } else if (rest.startsWith("(")) {
      i = substitutionEnd(word, i + 1, ps ? "`" : "\\");
      out += UNKNOWN;
    } else if (/^[{0-9@*#?$!_^-]/.test(rest)) {
      out += UNKNOWN;
      i += rest[0] === "{" ? Math.max(rest.indexOf("}"), 0) + 1 : 1;
    } else {
      out += "$";
    }
  }
  return out.replaceAll(LITERAL_DOLLAR, "$");
}

// Records what a Bash segment assigns, for the segments after it. Assignments in front of a
// command (`P=x cmd`) reach only that command, so they change nothing here.
function recordBashAssignments(words, vars, ctx) {
  const declares = BASH_DECLARE.has(words[0]);
  let start = declares ? 1 : 0;
  while (start < words.length && isOption(words[start])) start++;
  const assignments = [];
  for (const word of words.slice(start)) {
    const assignment = /^([A-Za-z_]\w*)(\+?)=(.*)$/s.exec(word);
    if (assignment !== null) assignments.push(assignment);
    else if (!declares) return;
  }
  for (const [, name, append, value] of assignments) {
    const expanded = expandWord(value, vars, ctx);
    vars.set(name, append ? lookup(name, vars, ctx) + expanded : expanded);
  }
}

// A PowerShell assignment `$x = <rhs>` runs <rhs> when it is a command, so the words left to judge
// are the right-hand side. A value the gate cannot read leaves the variable UNKNOWN.
function powershellAssignment(words, vars, ctx) {
  const target = /^\$((?:env:)?\w+)(.*)$/is.exec(words[0] ?? "");
  if (target === null) return undefined;
  const rest = target[2] === "" ? words.slice(1) : [target[2], ...words.slice(1)];
  const operator = /^([+\-*/%]?)=(.*)$/s.exec(rest[0] ?? "");
  if (operator === null) return undefined;
  const rhs = operator[2] === "" ? rest.slice(1) : [operator[2], ...rest.slice(1)];
  const expanded = rhs.map((word) => expandWord(word, vars, ctx));
  const key = target[1].toLowerCase();
  const value =
    expanded.length !== 1 || !["", "+"].includes(operator[1])
      ? UNKNOWN
      : (operator[1] === "+" ? lookup(target[1], vars, ctx) : "") + expanded[0];
  vars.set(key, value);
  return expanded;
}

function segments(tokens, ctx) {
  const result = [{ words: [], redirects: [] }];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    const current = result[result.length - 1];
    if (token.type === "sep") {
      result.push({ words: [], redirects: [] });
    } else if (token.type === "word") {
      current.words.push(token.value);
    } else if (tokens[i + 1]?.type === "word") {
      i++;
      if (token.type === "redirect") current.redirects.push(tokens[i].value);
    }
  }
  const vars = new Map();
  return result
    .map(({ words, redirects }) => {
      const expandedRedirects = redirects.map((word) => expandWord(word, vars, ctx));
      if (ctx.shell === "powershell") {
        const rhs = powershellAssignment(words, vars, ctx);
        if (rhs !== undefined) return { words: rhs, redirects: expandedRedirects };
      }
      const expanded = words.map((word) => expandWord(word, vars, ctx));
      if (ctx.shell !== "powershell") recordBashAssignments(words, vars, ctx);
      return { words: expanded, redirects: expandedRedirects };
    })
    .map(({ words, redirects }) => {
      let start = 0;
      while (start < words.length) {
        const word = words[start];
        if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(word)) {
          start++;
          continue;
        }
        const valueFlags = Object.hasOwn(COMMAND_PREFIXES, word) ? COMMAND_PREFIXES[word] : null;
        if (valueFlags === null) break;
        start++;
        while (start < words.length && isOption(words[start])) {
          start += valueFlags.includes(words[start]) ? 2 : 1;
        }
      }
      return { words: words.slice(start), redirects };
    })
    .filter(({ words, redirects }) => words.length > 0 || redirects.length > 0);
}

function commandName(word) {
  return path
    .basename(word ?? "")
    .toLowerCase()
    .replace(/\.exe$/, "");
}

const isOption = (word) => word.length > 1 && word.startsWith("-");
const operands = (args) => args.filter((arg) => !isOption(arg));

// Short-option cluster such as `-nm`: report flags seen before one that takes a value.
function shortFlags(args, takesValue) {
  const flags = new Set();
  for (const arg of args) {
    if (!/^-[A-Za-z]+$/.test(arg)) continue;
    for (const flag of arg.slice(1)) {
      flags.add(flag);
      if (takesValue.includes(flag)) break;
    }
  }
  return flags;
}

// ---------- git ----------

function parseGit(args) {
  const config = [];
  let dir = ".";
  let i = 0;
  while (i < args.length && isOption(args[i])) {
    if (args[i] === "-C") dir = args[i + 1] ?? ".";
    if (args[i] === "-c") config.push(args[i + 1] ?? "");
    i += args[i] === "-C" || args[i] === "-c" ? 2 : 1;
  }
  return { config, dir, sub: args[i], rest: args.slice(i + 1) };
}

// Untracked files survive `reset --hard`, and committed work stays in the reflog.
function hasUncommittedChanges(dir) {
  try {
    const status = execFileSync("git", ["status", "--porcelain", "--untracked-files=no"], {
      cwd: dir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    return status.trim() !== "";
  } catch {
    return true;
  }
}

const DISCARD_ALL = new Set([".", "./", ":/", "*"]);

function gitVerdict(args, ctx) {
  const { config, dir, sub, rest } = parseGit(args);
  if (config.some((kv) => /^core\.hookspath=/i.test(kv))) {
    return blocked(
      "overriding core.hooksPath skips the repository's git hooks.",
      "Run git without the override and fix what the hooks report.",
    );
  }
  if (rest.includes("--no-verify") || (sub === "commit" && shortFlags(rest, "mFCct").has("n"))) {
    return blocked(
      `\`git ${sub} --no-verify\` skips the repository's git hooks.`,
      "Run it without the flag and fix what the hooks report.",
    );
  }
  if (sub === "push") {
    const forced =
      rest.includes("--force") ||
      shortFlags(rest, "o").has("f") ||
      operands(rest).some((ref) => ref.startsWith("+"));
    if (forced) {
      return blocked(
        "a force push overwrites history others may have pulled.",
        "Push without force. If the branch must be rewritten, use --force-with-lease after the user agrees.",
      );
    }
  }
  if (
    sub === "reset" &&
    rest.includes("--hard") &&
    hasUncommittedChanges(resolveShellPath(dir, ctx))
  ) {
    return blocked(
      "`git reset --hard` would discard uncommitted changes.",
      "Commit them first (a WIP commit is fine) or restore the files you changed, then reset.",
    );
  }
  if (sub === "clean" && (rest.includes("--force") || shortFlags(rest, "e").has("f"))) {
    return blocked(
      "`git clean -f` deletes untracked files permanently.",
      "Delete the specific paths you created, or show `git clean -n` to the user.",
    );
  }
  const dashDash = rest.indexOf("--");
  const pathspecs = dashDash === -1 ? operands(rest) : rest.slice(dashDash + 1);
  const discardsAll = pathspecs.some((spec) => DISCARD_ALL.has(spec));
  const stagedOnly =
    (rest.includes("--staged") || shortFlags(rest, "s").has("S")) &&
    !rest.includes("--worktree") &&
    !shortFlags(rest, "s").has("W");
  if (discardsAll && (sub === "checkout" || (sub === "restore" && !stagedOnly))) {
    return blocked(
      "this discards every uncommitted change in the working tree.",
      "Restore only the files you changed.",
    );
  }
  return undefined;
}

// ---------- file-writing commands ----------

const PS_VALUE_PARAMS = new Set([
  "-path",
  "-literalpath",
  "-filepath",
  "-destination",
  "-value",
  "-encoding",
  "-include",
  "-exclude",
  "-filter",
  "-itemtype",
  "-name",
]);

function psArgs(args) {
  const named = new Map();
  const positional = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (isOption(arg) && PS_VALUE_PARAMS.has(arg.toLowerCase())) {
      named.set(arg.toLowerCase(), args[++i] ?? "");
    } else if (!isOption(arg)) {
      positional.push(arg);
    }
  }
  const pathArgs = ["-path", "-literalpath", "-filepath"].flatMap((p) =>
    named.has(p) ? [named.get(p)] : [],
  );
  return { named, positional, pathArgs };
}

function sedLikeTargets(args) {
  const files = [];
  let scriptGiven = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (["-e", "-f", "--expression", "--file"].includes(arg)) {
      scriptGiven = true;
      i++;
    } else if (!isOption(arg)) {
      if (scriptGiven) files.push(arg);
      else scriptGiven = true;
    }
  }
  return files;
}

// Returns { targets, removes, recursive } for commands that write or delete files.
function fileEffects(name, args, shell) {
  const ps = shell === "powershell";
  const removeNames = ps ? ["rm", "del", "erase", "ri", "rd", "rmdir", "remove-item"] : ["rm"];
  if (removeNames.includes(name)) {
    const parsed = ps ? psArgs(args) : undefined;
    const targets = parsed ? [...parsed.pathArgs, ...parsed.positional] : operands(args);
    const recursive = ps
      ? args.some((arg) => /^-r/i.test(arg))
      : args.includes("--recursive") ||
        shortFlags(args, "").has("r") ||
        shortFlags(args, "").has("R");
    return { targets, removes: true, recursive };
  }
  if (["cp", "copy", "cpi", "copy-item"].includes(name)) {
    if (!ps) return { targets: operands(args).slice(-1) };
    const { named, positional } = psArgs(args);
    return {
      targets: named.has("-destination") ? [named.get("-destination")] : positional.slice(1, 2),
    };
  }
  if (["mv", "move", "mi", "move-item"].includes(name)) {
    if (!ps) return { targets: operands(args), removes: true };
    const { named, positional, pathArgs } = psArgs(args);
    return {
      targets: [
        ...pathArgs,
        ...positional,
        ...(named.has("-destination") ? [named.get("-destination")] : []),
      ],
      removes: true,
    };
  }
  if (
    ps &&
    [
      "set-content",
      "sc",
      "add-content",
      "ac",
      "out-file",
      "new-item",
      "ni",
      "clear-content",
      "clc",
    ].includes(name)
  ) {
    const { positional, pathArgs } = psArgs(args);
    return { targets: pathArgs.length > 0 ? pathArgs : positional.slice(0, 1) };
  }
  if (name === "tee" || name === "truncate") return { targets: operands(args) };
  if (
    (name === "sed" || name === "perl") &&
    args.some((arg) => /^-[A-Za-z]*i/.test(arg) || arg.startsWith("--in-place"))
  ) {
    return { targets: sedLikeTargets(args) };
  }
  if (
    name === "npm" &&
    ((args[0] === "pkg" && ["set", "delete"].includes(args[1])) || args[0] === "set-script")
  ) {
    return { targets: ["package.json"] };
  }
  return { targets: [] };
}

// `bash -c "…"`, `pwsh -Command …`, and `eval …` run a command line of their own.
function nestedCommand(name, args, shell) {
  if (["bash", "sh", "zsh"].includes(name)) {
    const at = args.findIndex((arg) => /^-[a-z]*c$/.test(arg));
    return at === -1 ? undefined : { command: args[at + 1] ?? "", shell: "bash" };
  }
  if (["pwsh", "powershell"].includes(name)) {
    const at = args.findIndex((arg) => /^-(c|command)$/i.test(arg));
    return at === -1 ? undefined : { command: args.slice(at + 1).join(" "), shell: "powershell" };
  }
  if (["eval", "iex", "invoke-expression"].includes(name))
    return { command: args.join(" "), shell };
  return undefined;
}

// ---------- pre-PR review ----------

function reviewVerdict(dir, ctx) {
  let verdict;
  try {
    verdict = pushReadiness(resolveShellPath(dir, ctx));
  } catch (error) {
    verdict = {
      problem: `the agy-review record cannot be read: ${error.message}`,
      fix: "Repair or --reset the record.",
    };
  }
  return (
    verdict &&
    blocked(`the branch goes out without agy's review: ${verdict.problem}`, verdict.fix, REVIEW_ADR)
  );
}

const DIRECTORY_CHANGES = new Set([
  "cd",
  "chdir",
  "pushd",
  "popd",
  "sl",
  "set-location",
  "push-location",
  "pop-location",
]);

function commandVerdict(command, ctx) {
  const { tokens, substitutions } = tokenize(command, ctx.shell);
  let moved = ctx.moved ?? false;
  return strongest([
    ...segments(tokens, ctx).map((s) => {
      const verdict = segmentVerdict(s, { ...ctx, moved });
      // Any word counts, so `(cd x`, `{ cd x`, and `if cd x` need no parsing of their own.
      moved ||= s.words.some((w) => DIRECTORY_CHANGES.has(w.replace(/^\(+/, "").toLowerCase()));
      return verdict;
    }),
    ...substitutions.map((inner) => commandVerdict(inner, ctx)),
  ]);
}

function segmentVerdict({ words, redirects }, ctx) {
  const [first, ...args] = words;
  const name = commandName(first);
  const verdicts = [];
  if (name === "git") {
    verdicts.push(gitVerdict(args, ctx));
    const { dir, sub } = parseGit(args);
    if (sub === "push") verdicts.push(reviewVerdict(dir, ctx));
  }
  if (name === "gh" && args[0] === "pr" && args[1] === "create")
    verdicts.push(reviewVerdict(".", ctx));
  const nested = nestedCommand(name, args, ctx.shell);
  if (nested !== undefined) verdicts.push(commandVerdict(nested.command, { ...ctx, ...nested }));
  const { targets, removes = false, recursive = false } = fileEffects(name, args, ctx.shell);
  if (removes && recursive) {
    const victim = targets.find((target) => isDangerousRemoval(target, ctx));
    if (victim !== undefined) {
      verdicts.push(
        blocked(
          `\`${first} ${victim}\` recursively deletes the repository, its .git, a parent of it, or the home directory.`,
          "Delete only the specific build output or temporary directory you created.",
        ),
      );
    }
  }
  for (const target of [...targets, ...redirects]) {
    if (NULL_SINKS.has(target.toLowerCase())) continue;
    // Why not follow the `cd`: the gate only catches slips, and tracking the shell's directory
    // never ends (ADR-0032). A relative path after one is unknown, so it is not judged.
    const word = ctx.moved && !/^([\\/~]|[A-Za-z]:)/.test(target) ? `${UNKNOWN}/${target}` : target;
    // Resolving would fold `$UNKNOWN/..` away and judge a path the command may not write.
    const absPath = word.includes(UNKNOWN)
      ? `${ctx.cwd}${path.sep}${word}`
      : resolveShellPath(word, ctx);
    verdicts.push(writeVerdict(absPath, ctx));
  }
  return strongest(verdicts);
}

// ---------- entry ----------

function decide(input, env) {
  const projectDir = path.resolve(fromMsysPath(env.projectDir));
  const cwd = path.resolve(projectDir, fromMsysPath(input.cwd ?? "."));
  const ctx = {
    projectDir,
    // The project and the worktree the session runs in: deleting either is never routine.
    checkouts: [projectDir, enclosingCheckout(cwd, projectDir) ?? projectDir],
    homeDir: path.resolve(env.homeDir),
    cwd,
    env: env.vars,
    protectedPaths: loadProtectedPaths(projectDir, env.warn),
    shell: SHELL_TOOLS[input.tool_name],
  };
  const toolInput = input.tool_input ?? {};
  if (FILE_TOOLS.has(input.tool_name)) {
    const filePath = toolInput.file_path ?? toolInput.notebook_path;
    return typeof filePath === "string"
      ? writeVerdict(path.resolve(ctx.cwd, filePath), ctx)
      : undefined;
  }
  if (ctx.shell !== undefined && typeof toolInput.command === "string") {
    return commandVerdict(toolInput.command, ctx);
  }
  return undefined;
}

function main() {
  const warnings = [];
  let verdict;
  try {
    const input = JSON.parse(readFileSync(0, "utf8"));
    if (typeof input !== "object" || input === null || Array.isArray(input)) {
      throw new Error("the hook input is not a JSON object");
    }
    verdict = decide(input, {
      projectDir: process.env.CLAUDE_PROJECT_DIR ?? input.cwd ?? process.cwd(),
      homeDir: os.homedir(),
      vars: process.env,
      warn: (message) => warnings.push(message),
    });
  } catch (error) {
    // Why not fail closed: an input or a bug this hook cannot handle would then block every tool
    // call and lock the session; the Stop hook and CI still run the checks.
    warnings.push(`safety-gate: ${error.message}; nothing was checked.`);
  }
  const output = {};
  // stderr from a hook that exits 0 reaches no one, so warnings go to the user as systemMessage.
  if (warnings.length > 0) output.systemMessage = warnings.join("\n");
  if (verdict !== undefined) {
    output.hookSpecificOutput = {
      hookEventName: "PreToolUse",
      permissionDecision: verdict.decision,
      permissionDecisionReason: verdict.reason,
    };
    // An "ask" reason is shown only to the user, so pass it to the agent as context too.
    if (verdict.decision === "ask") output.hookSpecificOutput.additionalContext = verdict.reason;
  }
  if (Object.keys(output).length > 0) process.stdout.write(JSON.stringify(output));
}

main();
