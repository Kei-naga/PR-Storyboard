import { createRequire } from "node:module";
import path from "node:path";

export interface ParsedImport {
  specifier: string;
  importedNames: ReadonlyArray<string>;
}

export type ExportKind =
  | "function"
  | "class"
  | "interface"
  | "type"
  | "variable"
  | "enum"
  | "trait"
  | "reexport";

export interface ParsedExport {
  name: string;
  kind: ExportKind;
  signature: string;
}

export interface ParsedAbstraction {
  name: string;
  kind: "interface" | "abstract-class" | "trait";
}

export interface ParsedImplementation {
  targetName: string;
  implementorName: string;
}

export interface ParsedFileFacts {
  language: string;
  imports: ReadonlyArray<ParsedImport>;
  exports: ReadonlyArray<ParsedExport>;
  abstractions: ReadonlyArray<ParsedAbstraction>;
  implementations: ReadonlyArray<ParsedImplementation>;
}

export interface CodeParser {
  parse(filePath: string, content: string): ParsedFileFacts;
}

type SupportedTsLanguage = "typescript" | "tsx" | "javascript" | "python" | "go";

interface SyntaxNode {
  type: string;
  text: string;
  namedChildren: Array<SyntaxNode>;
  childForFieldName(fieldName: string): SyntaxNode | null;
}

interface SyntaxTree {
  rootNode: SyntaxNode;
  delete(): void;
}

interface TreeSitterParserInstance {
  setLanguage(language: unknown): void;
  parse(input: string): SyntaxTree | null;
  delete(): void;
}

interface TreeSitterModule {
  Parser: {
    init(options?: { locateFile: (file: string, folder: string) => string }): Promise<void>;
    new (): TreeSitterParserInstance;
  };
  Language: {
    load(path: string): Promise<unknown>;
  };
}

const EXTENSION_LANGUAGE_MAP: ReadonlyMap<string, SupportedTsLanguage> = new Map([
  [".ts", "typescript"],
  [".mts", "typescript"],
  [".cts", "typescript"],
  [".tsx", "tsx"],
  [".js", "javascript"],
  [".mjs", "javascript"],
  [".cjs", "javascript"],
  [".jsx", "javascript"],
  [".py", "python"],
  [".go", "go"],
]);

const LANGUAGE_WASM_FILES: Record<SupportedTsLanguage, string> = {
  typescript: "tree-sitter-typescript.wasm",
  tsx: "tree-sitter-tsx.wasm",
  javascript: "tree-sitter-javascript.wasm",
  python: "tree-sitter-python.wasm",
  go: "tree-sitter-go.wasm",
};

function collapseWhitespace(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function unquoteString(raw: string): string {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'")) ||
    (trimmed.startsWith("`") && trimmed.endsWith("`"))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function headerBeforeBrace(text: string): string {
  const idx = text.indexOf("{");
  const head = idx === -1 ? text : text.slice(0, idx);
  return collapseWhitespace(head);
}

function extractJsTsClassHeritage(
  classNode: SyntaxNode,
  implementorName: string,
  implementations: Array<ParsedImplementation>,
): void {
  for (const child of classNode.namedChildren) {
    if (child.type !== "class_heritage") {
      continue;
    }
    for (const clause of child.namedChildren) {
      if (clause.type === "implements_clause" || clause.type === "extends_clause") {
        for (const item of clause.namedChildren) {
          const baseName = item.text.split("<")[0]?.trim();
          if (baseName && /^[A-Za-z_$][A-Za-z0-9_$.]*$/.test(baseName)) {
            const simpleName = baseName.split(".").at(-1) ?? baseName;
            implementations.push({ targetName: simpleName, implementorName });
          }
        }
      }
    }
  }
}

function extractJsTsImportNames(importNode: SyntaxNode): Array<string> {
  const clause = importNode.namedChildren.find((c) => c.type === "import_clause");
  if (!clause) {
    return ["*"];
  }
  const names: Array<string> = [];
  for (const part of clause.namedChildren) {
    if (part.type === "identifier") {
      names.push("default");
    } else if (part.type === "namespace_import") {
      names.push("*");
    } else if (part.type === "named_imports") {
      for (const spec of part.namedChildren) {
        if (spec.type === "import_specifier") {
          const imported = spec.childForFieldName("name") ?? spec.namedChildren[0];
          if (imported) {
            names.push(imported.text.trim());
          }
        }
      }
    }
  }
  return names.length > 0 ? names : ["*"];
}

function extractJsTsVariableSignature(declarator: SyntaxNode): string {
  const nameNode = declarator.childForFieldName("name");
  const name = nameNode?.text.trim() ?? "";
  const typeNode = declarator.childForFieldName("type");
  const valueNode = declarator.childForFieldName("value");
  if (
    valueNode &&
    (valueNode.type === "arrow_function" || valueNode.type === "function_expression")
  ) {
    const params = valueNode.childForFieldName("parameters")?.text ?? "()";
    const ret = valueNode.childForFieldName("return_type")?.text ?? "";
    return collapseWhitespace(`variable ${name}${typeNode ? typeNode.text : ""}: ${params}${ret}`);
  }
  return collapseWhitespace(`variable ${name}${typeNode ? typeNode.text : ""}`);
}

function extractJsTsDeclarationExport(
  decl: SyntaxNode,
  exports: Array<ParsedExport>,
  abstractions: Array<ParsedAbstraction>,
  implementations: Array<ParsedImplementation>,
): void {
  switch (decl.type) {
    case "function_declaration":
    case "generator_function_declaration":
    case "function_signature": {
      const name = decl.childForFieldName("name")?.text.trim();
      if (name) {
        exports.push({ name, kind: "function", signature: headerBeforeBrace(decl.text) });
      }
      break;
    }
    case "abstract_class_declaration":
    case "class_declaration": {
      const name = decl.childForFieldName("name")?.text.trim();
      if (name) {
        exports.push({ name, kind: "class", signature: headerBeforeBrace(decl.text) });
        if (decl.type === "abstract_class_declaration") {
          abstractions.push({ name, kind: "abstract-class" });
        }
        extractJsTsClassHeritage(decl, name, implementations);
      }
      break;
    }
    case "interface_declaration": {
      const name = decl.childForFieldName("name")?.text.trim();
      if (name) {
        exports.push({ name, kind: "interface", signature: collapseWhitespace(decl.text) });
        abstractions.push({ name, kind: "interface" });
      }
      break;
    }
    case "type_alias_declaration": {
      const name = decl.childForFieldName("name")?.text.trim();
      if (name) {
        exports.push({ name, kind: "type", signature: collapseWhitespace(decl.text) });
      }
      break;
    }
    case "enum_declaration": {
      const name = decl.childForFieldName("name")?.text.trim();
      if (name) {
        exports.push({ name, kind: "enum", signature: collapseWhitespace(decl.text) });
      }
      break;
    }
    case "lexical_declaration":
    case "variable_declaration": {
      for (const child of decl.namedChildren) {
        if (child.type !== "variable_declarator") continue;
        const nameNode = child.childForFieldName("name");
        if (nameNode && nameNode.type === "identifier") {
          exports.push({
            name: nameNode.text.trim(),
            kind: "variable",
            signature: extractJsTsVariableSignature(child),
          });
        }
      }
      break;
    }
  }
}

function extractJsTsFacts(root: SyntaxNode, language: SupportedTsLanguage): ParsedFileFacts {
  const imports: Array<ParsedImport> = [];
  const exports: Array<ParsedExport> = [];
  const abstractions: Array<ParsedAbstraction> = [];
  const implementations: Array<ParsedImplementation> = [];

  for (const node of root.namedChildren) {
    if (node.type === "import_statement") {
      const source = node.childForFieldName("source");
      if (source) {
        imports.push({
          specifier: unquoteString(source.text),
          importedNames: extractJsTsImportNames(node),
        });
      }
      continue;
    }

    if (node.type === "export_statement") {
      const source = node.childForFieldName("source");
      const declaration = node.childForFieldName("declaration");
      if (source) {
        const specifier = unquoteString(source.text);
        const exportClause = node.namedChildren.find((c) => c.type === "export_clause");
        if (exportClause) {
          const importedNames: Array<string> = [];
          for (const spec of exportClause.namedChildren) {
            if (spec.type !== "export_specifier") continue;
            const local = spec.childForFieldName("name")?.text.trim();
            const alias = spec.childForFieldName("alias")?.text.trim() ?? local;
            if (local) importedNames.push(local);
            if (alias) {
              exports.push({
                name: alias,
                kind: "reexport",
                signature: `reexport ${alias} from ${specifier}`,
              });
            }
          }
          imports.push({
            specifier,
            importedNames: importedNames.length > 0 ? importedNames : ["*"],
          });
        } else {
          imports.push({ specifier, importedNames: ["*"] });
          exports.push({ name: "*", kind: "reexport", signature: `reexport * from ${specifier}` });
        }
      } else if (declaration) {
        extractJsTsDeclarationExport(declaration, exports, abstractions, implementations);
      } else {
        const exportClause = node.namedChildren.find((c) => c.type === "export_clause");
        if (exportClause) {
          for (const spec of exportClause.namedChildren) {
            if (spec.type !== "export_specifier") continue;
            const local = spec.childForFieldName("name")?.text.trim();
            const alias = spec.childForFieldName("alias")?.text.trim() ?? local;
            if (alias) {
              exports.push({ name: alias, kind: "reexport", signature: `export ${alias}` });
            }
          }
        } else if (/\bexport\s+default\b/.test(node.text)) {
          exports.push({
            name: "default",
            kind: "variable",
            signature: headerBeforeBrace(node.text),
          });
        }
      }
      continue;
    }

    if (node.type === "class_declaration" || node.type === "abstract_class_declaration") {
      const name = node.childForFieldName("name")?.text.trim();
      if (name) {
        if (node.type === "abstract_class_declaration") {
          abstractions.push({ name, kind: "abstract-class" });
        }
        extractJsTsClassHeritage(node, name, implementations);
      }
      continue;
    }

    if (node.type === "interface_declaration") {
      const name = node.childForFieldName("name")?.text.trim();
      if (name) {
        abstractions.push({ name, kind: "interface" });
      }
    }
  }

  return { language, imports, exports, abstractions, implementations };
}

function extractPythonFacts(root: SyntaxNode): ParsedFileFacts {
  const imports: Array<ParsedImport> = [];
  const exports: Array<ParsedExport> = [];
  const abstractions: Array<ParsedAbstraction> = [];
  const implementations: Array<ParsedImplementation> = [];

  for (const rawNode of root.namedChildren) {
    const node =
      rawNode.type === "decorated_definition"
        ? (rawNode.childForFieldName("definition") ?? rawNode)
        : rawNode;

    if (node.type === "import_statement") {
      for (const child of node.namedChildren) {
        const modName =
          child.type === "aliased_import"
            ? child.childForFieldName("name")?.text.trim()
            : child.text.trim();
        if (modName) {
          imports.push({ specifier: modName, importedNames: ["*"] });
        }
      }
      continue;
    }

    if (node.type === "import_from_statement") {
      const modNode = node.childForFieldName("module_name");
      const specifier = modNode?.text.trim() ?? "";
      const importedNames: Array<string> = [];
      for (const child of node.namedChildren) {
        if (child === modNode) continue;
        if (child.type === "wildcard_import") {
          importedNames.push("*");
        } else if (child.type === "aliased_import") {
          const original = child.childForFieldName("name")?.text.trim();
          if (original) importedNames.push(original);
        } else if (child.type === "dotted_name" || child.type === "identifier") {
          importedNames.push(child.text.trim());
        }
      }
      if (specifier) {
        imports.push({
          specifier,
          importedNames: importedNames.length > 0 ? importedNames : ["*"],
        });
      }
      continue;
    }

    if (node.type === "function_definition") {
      const name = node.childForFieldName("name")?.text.trim();
      if (name && !name.startsWith("_")) {
        const params = node.childForFieldName("parameters")?.text ?? "()";
        const ret = node.childForFieldName("return_type")?.text;
        const header = collapseWhitespace(`def ${name}${params}${ret ? ` -> ${ret}` : ""}`);
        exports.push({ name, kind: "function", signature: header });
      }
      continue;
    }

    if (node.type === "class_definition") {
      const name = node.childForFieldName("name")?.text.trim();
      if (!name) continue;
      const superclasses = node.childForFieldName("superclasses");
      const header = collapseWhitespace(`class ${name}${superclasses ? superclasses.text : ""}`);
      if (!name.startsWith("_")) {
        exports.push({ name, kind: "class", signature: header });
      }
      if (superclasses) {
        for (const base of superclasses.namedChildren) {
          const baseName = base.text.split(".").at(-1)?.trim();
          if (!baseName) continue;
          if (baseName === "ABC" || baseName === "Protocol") {
            abstractions.push({ name, kind: "abstract-class" });
          } else {
            implementations.push({ targetName: baseName, implementorName: name });
          }
        }
      }
    }
  }

  return { language: "python", imports, exports, abstractions, implementations };
}

function isGoExported(name: string): boolean {
  const first = name.charCodeAt(0);
  return first >= 65 && first <= 90;
}

function extractGoFacts(root: SyntaxNode): ParsedFileFacts {
  const imports: Array<ParsedImport> = [];
  const exports: Array<ParsedExport> = [];
  const abstractions: Array<ParsedAbstraction> = [];
  const implementations: Array<ParsedImplementation> = [];

  for (const node of root.namedChildren) {
    if (node.type === "import_declaration") {
      const specs: Array<SyntaxNode> = [];
      for (const child of node.namedChildren) {
        if (child.type === "import_spec") {
          specs.push(child);
        } else if (child.type === "import_spec_list") {
          for (const item of child.namedChildren) {
            if (item.type === "import_spec") specs.push(item);
          }
        }
      }
      for (const spec of specs) {
        const pathNode = spec.childForFieldName("path");
        if (pathNode) {
          imports.push({ specifier: unquoteString(pathNode.text), importedNames: ["*"] });
        }
      }
      continue;
    }

    if (node.type === "function_declaration") {
      const name = node.childForFieldName("name")?.text.trim();
      if (name && isGoExported(name)) {
        exports.push({ name, kind: "function", signature: headerBeforeBrace(node.text) });
      }
      continue;
    }

    if (node.type === "method_declaration") {
      const name = node.childForFieldName("name")?.text.trim();
      if (name && isGoExported(name)) {
        const receiver = node.childForFieldName("receiver")?.text ?? "";
        const receiverMatch = /\*?([A-Za-z0-9_]+)\s*\)/.exec(receiver);
        const fullName = receiverMatch?.[1] ? `${receiverMatch[1]}.${name}` : name;
        exports.push({ name: fullName, kind: "function", signature: headerBeforeBrace(node.text) });
      }
      continue;
    }

    if (node.type === "type_declaration") {
      for (const spec of node.namedChildren) {
        if (spec.type !== "type_spec") continue;
        const name = spec.childForFieldName("name")?.text.trim();
        const typeNode = spec.childForFieldName("type");
        if (!name || !typeNode) continue;
        const isIface = typeNode.type === "interface_type";
        if (isIface) {
          abstractions.push({ name, kind: "interface" });
        }
        if (isGoExported(name)) {
          exports.push({
            name,
            kind: isIface ? "interface" : "type",
            signature: collapseWhitespace(`type ${name} ${typeNode.text}`),
          });
        }
      }
    }
  }

  return { language: "go", imports, exports, abstractions, implementations };
}

function parseWithRegexFallback(filePath: string, content: string): ParsedFileFacts {
  const imports: Array<ParsedImport> = [];
  const exports: Array<ParsedExport> = [];
  const abstractions: Array<ParsedAbstraction> = [];
  const implementations: Array<ParsedImplementation> = [];

  if (content.trim().length === 0) {
    return { language: "fallback", imports, exports, abstractions, implementations };
  }

  // Generic ESM-style imports/re-exports
  for (const match of content.matchAll(
    /\b(?:import|export)\s+(?:type\s+)?(?:(\*\s+as\s+[A-Za-z_$][\w$]*|\{[^}]*\}|[A-Za-z_$][\w$]*)\s+from\s+)?["']([^"']+)["']/g,
  )) {
    const clause = match[1]?.trim() ?? "";
    const specifier = match[2]?.trim();
    if (!specifier) continue;
    const names: Array<string> = [];
    if (clause.startsWith("*")) {
      names.push("*");
    } else if (clause.startsWith("{") && clause.endsWith("}")) {
      for (const raw of clause.slice(1, -1).split(",")) {
        const base = raw
          .trim()
          .split(/\s+as\s+/)[0]
          ?.trim();
        if (base) names.push(base);
      }
    } else if (clause.length > 0) {
      names.push("default");
    } else {
      names.push("*");
    }
    imports.push({ specifier, importedNames: names.length > 0 ? names : ["*"] });
  }

  // Rust use statements: use crate::a::b; / use crate::a::{X, Y};
  for (const match of content.matchAll(
    /\buse\s+((?:crate|super)(?:::[A-Za-z_][\w]*)+)(?:::\{([^}]+)\})?\s*;/g,
  )) {
    const modPath = match[1]?.trim();
    const braceList = match[2];
    if (!modPath) continue;
    if (braceList !== undefined) {
      const names = braceList
        .split(",")
        .map((item) =>
          item
            .trim()
            .split(/\s+as\s+/)[0]
            ?.trim(),
        )
        .filter((item): item is string => Boolean(item));
      imports.push({ specifier: modPath, importedNames: names.length > 0 ? names : ["*"] });
    } else {
      const lastSeg = modPath.split("::").at(-1);
      imports.push({ specifier: modPath, importedNames: lastSeg ? [lastSeg] : ["*"] });
    }
  }

  const isRust = filePath.toLowerCase().endsWith(".rs");
  if (isRust) {
    for (const match of content.matchAll(
      /^\s*pub(?:\([^)]*\))?\s+(?:async\s+)?(fn|struct|enum|trait|type|const)\s+([A-Za-z_][\w]*)([^\n{;]*)/gm,
    )) {
      const rawKind = match[1] as string;
      const name = match[2] as string;
      const tail = collapseWhitespace(match[3] ?? "");
      const kind: ExportKind =
        rawKind === "fn"
          ? "function"
          : rawKind === "trait"
            ? "trait"
            : rawKind === "enum"
              ? "enum"
              : rawKind === "const"
                ? "variable"
                : rawKind === "struct"
                  ? "class"
                  : "type";
      exports.push({
        name,
        kind,
        signature: collapseWhitespace(`pub ${rawKind} ${name}${tail ? ` ${tail}` : ""}`),
      });
    }
    for (const match of content.matchAll(
      /^\s*(?:pub(?:\([^)]*\))?\s+)?trait\s+([A-Za-z_][\w]*)/gm,
    )) {
      const name = match[1];
      if (name) abstractions.push({ name, kind: "trait" });
    }
    for (const match of content.matchAll(
      /^\s*impl(?:<[^>]*>)?\s+([A-Za-z_][\w]*)(?:<[^>]*>)?\s+for\s+([A-Za-z_][\w]*)/gm,
    )) {
      const targetName = match[1];
      const implementorName = match[2];
      if (targetName && implementorName) {
        implementations.push({ targetName, implementorName });
      }
    }
  } else {
    for (const match of content.matchAll(
      /^\s*export\s+(?:async\s+)?(function|class|interface|type|enum|const|let|var)\s+([A-Za-z_$][\w$]*)([^\n{;]*)/gm,
    )) {
      const rawKind = match[1] as string;
      const name = match[2] as string;
      const tail = collapseWhitespace(match[3] ?? "");
      const kind: ExportKind =
        rawKind === "const" || rawKind === "let" || rawKind === "var"
          ? "variable"
          : (rawKind as ExportKind);
      exports.push({
        name,
        kind,
        signature: collapseWhitespace(`${rawKind} ${name}${tail ? ` ${tail}` : ""}`),
      });
    }
    for (const match of content.matchAll(/^\s*(?:export\s+)?interface\s+([A-Za-z_$][\w$]*)/gm)) {
      const name = match[1];
      if (name) abstractions.push({ name, kind: "interface" });
    }
    for (const match of content.matchAll(
      /^\s*(?:export\s+)?abstract\s+class\s+([A-Za-z_$][\w$]*)/gm,
    )) {
      const name = match[1];
      if (name) abstractions.push({ name, kind: "abstract-class" });
    }
    for (const match of content.matchAll(
      /^\s*(?:export\s+)?class\s+([A-Za-z_$][\w$]*)\s+(?:extends|implements)\s+([A-Za-z_$][\w$]*)/gm,
    )) {
      const implementorName = match[1];
      const targetName = match[2];
      if (implementorName && targetName) {
        implementations.push({ targetName, implementorName });
      }
    }
  }

  return { language: "fallback", imports, exports, abstractions, implementations };
}

export function createRegexCodeParser(): CodeParser {
  return {
    parse(filePath: string, content: string): ParsedFileFacts {
      try {
        return parseWithRegexFallback(filePath, content);
      } catch {
        return {
          language: "fallback",
          imports: [],
          exports: [],
          abstractions: [],
          implementations: [],
        };
      }
    },
  };
}

async function initializeTreeSitterParser(): Promise<CodeParser> {
  const require = createRequire(import.meta.url);
  const pkgPath = require.resolve("@vscode/tree-sitter-wasm/package.json");
  const wasmDir = path.join(path.dirname(pkgPath), "wasm");
  const treeSitter = require("@vscode/tree-sitter-wasm") as TreeSitterModule;

  await treeSitter.Parser.init({
    locateFile(file: string): string {
      return path.join(wasmDir, file);
    },
  });

  const languages = new Map<SupportedTsLanguage, unknown>();
  for (const [langKey, wasmFile] of Object.entries(LANGUAGE_WASM_FILES) as Array<
    [SupportedTsLanguage, string]
  >) {
    const loaded = await treeSitter.Language.load(path.join(wasmDir, wasmFile));
    languages.set(langKey, loaded);
  }

  const parserInstance = new treeSitter.Parser();

  return {
    parse(filePath: string, content: string): ParsedFileFacts {
      const ext = path.extname(filePath).toLowerCase();
      const langKey = EXTENSION_LANGUAGE_MAP.get(ext);
      if (langKey === undefined) {
        return parseWithRegexFallback(filePath, content);
      }
      if (content.trim().length === 0) {
        return {
          language: langKey,
          imports: [],
          exports: [],
          abstractions: [],
          implementations: [],
        };
      }
      try {
        const language = languages.get(langKey);
        parserInstance.setLanguage(language);
        const tree = parserInstance.parse(content);
        if (tree === null) {
          return parseWithRegexFallback(filePath, content);
        }
        try {
          if (langKey === "python") {
            return extractPythonFacts(tree.rootNode);
          }
          if (langKey === "go") {
            return extractGoFacts(tree.rootNode);
          }
          return extractJsTsFacts(tree.rootNode, langKey);
        } finally {
          tree.delete();
        }
      } catch {
        return parseWithRegexFallback(filePath, content);
      }
    },
  };
}

export function createCachedAsyncFactory<T>(factory: () => Promise<T>): () => Promise<T> {
  let cached: Promise<T> | undefined;
  return () => {
    if (cached === undefined) {
      cached = factory().catch((error: unknown) => {
        cached = undefined;
        throw error;
      });
    }
    return cached;
  };
}

const getCachedTreeSitterParser = createCachedAsyncFactory(initializeTreeSitterParser);

export function createTreeSitterCodeParser(): Promise<CodeParser> {
  return getCachedTreeSitterParser();
}
