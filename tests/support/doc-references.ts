import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

/** A reference that may stay broken, with the reason it is kept (an Accepted ADR is never edited). */
export type AllowedBrokenReference = { file: string; reference: string; reason: string };

/** `target` as written at `index`; `resolved` relative to the repository root. */
type Reference = { index: number; target: string; resolved: string };

const ADR_DIR = "docs/adr";
const ADR_FILE = /^(\d{4})-[a-z0-9]+(?:-[a-z0-9]+)*\.md$/;
const ADR_STATUS = /^- ステータス: (Accepted|Superseded by ADR-(\d{4}))$/m;
const ADR_DATE = /^- 日付: (\d{4}-\d{2}-\d{2})$/m;
const ROOT_DOC = /^[A-Z][A-Z0-9_-]*\.md$/;
const URL_SCHEME = /^[a-z][a-z0-9+.-]*:/i;

/**
 * Lists every broken pointer in the repository's prose: paths, links, `@` imports, ADR numbers,
 * and `§N` headings cited by the root guides and READMEs, `docs/**`, and the oracles, plus every
 * ADR whose file name, title, status, or date breaks the format of
 * docs/adr/0001-where-information-lives.md.
 */
export function findBrokenDocReferences(
  root: string,
  allowed: readonly AllowedBrokenReference[] = [],
): string[] {
  const problems: string[] = [];
  const unused = new Set(allowed);
  const report = (file: string, text: string, index: number, message: string, target?: string) => {
    const exception = allowed.find((a) => a.file === file && a.reference === target);
    if (exception) {
      unused.delete(exception);
      return;
    }
    problems.push(`${file}:${lineOf(text, index)}: ${message}`);
  };

  const adrNumbers = checkAdrFormat(root, problems);
  const rootEntries = new Set(readdirSync(root));
  const markdown = [
    ...["AGENTS.md", "CLAUDE.md", "CONTRIBUTING.md", "README.md", "README.ja.md"].filter((f) =>
      rootEntries.has(f),
    ),
    ...listFiles(root, "docs").filter((f) => f.endsWith(".md")),
  ];
  const oracles = listFiles(root, "oracles").filter((f) => f.endsWith(".ts"));

  for (const file of [...markdown, ...oracles]) {
    const raw = read(root, file);
    const isMarkdown = file.endsWith(".md");
    const text = isMarkdown ? blankFencedBlocks(raw) : raw;
    const references = isMarkdown ? markdownReferences(text, rootEntries, file) : [];
    // A `docs/` that continues a URL or a longer path is not rooted at this repository.
    for (const match of text.matchAll(/(?<![\w./:@-])docs\/[\w./-]*\w\.md\b/g)) {
      if (
        !references.some(
          (r) => r.index <= match.index && match.index < r.index + r.target.length + 2,
        )
      ) {
        references.push({
          index: match.index,
          target: match[0],
          resolved: path.posix.normalize(match[0]),
        });
      }
    }
    references.sort((a, b) => a.index - b.index);

    for (const ref of references) {
      if (ref.resolved === ".." || ref.resolved.startsWith("../")) {
        report(file, text, ref.index, `${ref.target} points outside the repository`, ref.target);
      } else if (!pathResolves(root, ref.resolved)) {
        report(file, text, ref.index, `${ref.target} does not exist`, ref.target);
      }
    }
    for (const match of text.matchAll(/\bADR-(\d{4})\b/g)) {
      if (!adrNumbers.has(Number(match[1]))) {
        report(file, text, match.index, `${match[0]} has no file in ${ADR_DIR}/`, match[0]);
      }
    }
    for (const match of text.matchAll(/§(\d+(?:\.\d+)*)/g)) {
      const document = documentBefore(text, match.index, references);
      if (document === undefined) {
        report(file, text, match.index, `${match[0]} names no document before it in its paragraph`);
      } else if (
        pathResolves(root, document) &&
        !headingNumbers(root, document).has(match[1] ?? "")
      ) {
        report(
          file,
          text,
          match.index,
          `${document} has no heading ${match[0]}`,
          `${document} ${match[0]}`,
        );
      }
    }
  }

  for (const exception of unused) {
    problems.push(
      `${exception.file}: allowed broken reference ${exception.reference} is not broken`,
    );
  }
  return problems;
}

function checkAdrFormat(root: string, problems: string[]): Set<number> {
  const files = listFiles(root, ADR_DIR).map((f) => path.posix.basename(f));
  const numbers = new Set<number>();
  const statuses = new Map<string, string>();
  for (const name of files) {
    const number = ADR_FILE.exec(name)?.[1];
    const file = `${ADR_DIR}/${name}`;
    if (number === undefined) {
      problems.push(`${file}: file name is not NNNN-kebab-case.md`);
      continue;
    }
    if (numbers.has(Number(number))) problems.push(`${file}: ADR-${number} is numbered twice`);
    numbers.add(Number(number));
    const text = read(root, file);
    if (!text.startsWith(`# ADR-${number}: `)) {
      problems.push(`${file}:1: title is not "# ADR-${number}: <title>"`);
    }
    const status = ADR_STATUS.exec(text);
    if (status === null) {
      problems.push(`${file}: status is not "- ステータス: Accepted" or "Superseded by ADR-NNNN"`);
    } else if (status[2] !== undefined) {
      statuses.set(file, status[2]);
    }
    const date = ADR_DATE.exec(text)?.[1];
    if (date === undefined || !isCalendarDate(date)) {
      problems.push(`${file}: date is not "- 日付: YYYY-MM-DD"`);
    }
  }
  for (const [file, successor] of statuses) {
    if (!numbers.has(Number(successor)) || file.startsWith(`${ADR_DIR}/${successor}-`)) {
      problems.push(`${file}: superseded by ADR-${successor}, which is not another ADR`);
    }
  }
  const sorted = [...numbers].sort((a, b) => a - b);
  if (sorted.some((n, i) => n !== i + 1)) {
    problems.push(`${ADR_DIR}: ADR numbers are not consecutive from 0001`);
  }
  return numbers;
}

/** Root-relative paths in code spans, plus file-relative Markdown links and `@` imports. */
function markdownReferences(
  text: string,
  rootEntries: ReadonlySet<string>,
  file: string,
): Reference[] {
  const references: Reference[] = [];
  const fromFile = (target: string) => path.posix.join(path.posix.dirname(file), target);
  for (const match of text.matchAll(/`([^`\n]+)`/g)) {
    const span = match[1] ?? "";
    if (/[\s<>{}]|\.\.\./.test(span) || /^[/@]/.test(span)) continue;
    const head = span.split("/")[0] ?? "";
    if ((span.includes("/") && rootEntries.has(head)) || ROOT_DOC.test(span)) {
      references.push({
        index: match.index + 1,
        target: span,
        resolved: path.posix.normalize(span),
      });
    }
  }
  for (const match of text.matchAll(/\]\(([^)\s]+)\)/g)) {
    const target = (match[1] ?? "").split("#")[0] ?? "";
    if (target !== "" && !URL_SCHEME.test(target)) {
      references.push({ index: match.index + 2, target, resolved: fromFile(target) });
    }
  }
  for (const match of text.matchAll(/^@(\S+)$/gm)) {
    const target = match[1] ?? "";
    references.push({ index: match.index + 1, target, resolved: fromFile(target) });
  }
  return references;
}

/** The last Markdown document named before `index` in the same paragraph, as a root path. */
function documentBefore(
  text: string,
  index: number,
  references: readonly Reference[],
): string | undefined {
  const paragraphStart = Math.max(
    0,
    ...[...text.slice(0, index).matchAll(/\n[ \t]*(?:\*|\/\/)?[ \t]*\n/g)].map(
      (m) => m.index + m[0].length,
    ),
  );
  const ref = references.findLast(
    (r) => r.index >= paragraphStart && r.index < index && r.target.endsWith(".md"),
  );
  return ref?.resolved;
}

function headingNumbers(root: string, document: string): Set<string> {
  const text = read(root, document);
  return new Set(
    [...text.matchAll(/^#{1,6}[ \t]+(\d+(?:\.\d+)*)\.?[ \t]/gm)].map((m) => m[1] ?? ""),
  );
}

/**
 * Exists inside `root` with this exact spelling, as on a case-sensitive file system; a glob
 * matches a file. `target` is normalized, so a `..` segment can only be one that leaves `root`.
 */
function pathResolves(root: string, target: string): boolean {
  const segments = target.split("/").filter((s) => s !== "" && s !== ".");
  const firstGlob = segments.findIndex((s) => /[*?]/.test(s));
  const fixed = firstGlob === -1 ? segments : segments.slice(0, firstGlob);
  let dir = root;
  for (const [i, segment] of fixed.entries()) {
    if (segment === ".." || !safeReaddir(dir).includes(segment)) return false;
    dir = path.join(dir, segment);
    if (isNestedCheckout(dir)) return false;
    const isLast = i === fixed.length - 1;
    if (!isLast || target.endsWith("/") || firstGlob !== -1) {
      if (!statSync(dir).isDirectory()) return false;
    }
  }
  if (firstGlob === -1) return true;
  const pattern = globToRegExp(segments.slice(firstGlob).join("/"));
  for (const file of walkFiles(dir, ".")) {
    if (pattern.test(file)) return true;
  }
  return false;
}

function globToRegExp(glob: string): RegExp {
  const source = glob
    .split(/(\*\*\/|\*\*|\*|\?)/)
    .map((part) => {
      if (part === "**/") return "(?:.*/)?";
      if (part === "**") return ".*";
      if (part === "*") return "[^/]*";
      if (part === "?") return "[^/]";
      return part.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    })
    .join("");
  return new RegExp(`^${source}$`);
}

/** Files under `dir`, as sorted `/`-separated paths relative to `root`. */
function listFiles(root: string, dir: string): string[] {
  return [...walkFiles(root, dir)].sort();
}

/** Files under `dir`, lazily, as `/`-separated paths relative to `root`, outside nested checkouts. */
function* walkFiles(root: string, dir: string): Generator<string> {
  const absolute = path.join(root, dir);
  if (!statSync(absolute, { throwIfNoEntry: false })?.isDirectory()) return;
  for (const entry of readdirSync(absolute, { withFileTypes: true })) {
    const child = dir === "." ? entry.name : `${dir}/${entry.name}`;
    if (entry.isDirectory() && !isNestedCheckout(path.join(root, child))) {
      yield* walkFiles(root, child);
    } else if (entry.isFile()) yield child;
  }
}

/**
 * A directory below the repository root that holds its own `.git`, such as a worktree under
 * `.claude/worktrees/<name>`: another checkout, so its files are not this repository's.
 */
function isNestedCheckout(absoluteDir: string): boolean {
  return safeReaddir(absoluteDir).includes(".git");
}

function safeReaddir(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

function read(root: string, file: string): string {
  return readFileSync(path.join(root, file), "utf8").replaceAll("\r\n", "\n");
}

function blankFencedBlocks(text: string): string {
  return text.replace(/^```[^\n]*\n[\s\S]*?^```[^\n]*$/gm, (block) => block.replace(/[^\n]/g, " "));
}

function isCalendarDate(value: string): boolean {
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
}

function lineOf(text: string, index: number): number {
  return text.slice(0, index).split("\n").length;
}
