import { describe, expect, it } from "vitest";
import { resolveCodeParser } from "./analyze-pr-deep.js";
import {
  createCachedAsyncFactory,
  createRegexCodeParser,
  createTreeSitterCodeParser,
} from "./code-parser.js";

describe("CodeParser (tree-sitter WASM + regex fallback)", () => {
  it("parses TypeScript imports, exports, abstractions, and implementations via tree-sitter", async () => {
    const parser = await createTreeSitterCodeParser();
    const facts = parser.parse(
      "src/service.ts",
      [
        'import { verify, helper as h } from "./auth.js";',
        'import type { Token } from "../types.js";',
        'import * as ns from "./ns.js";',
        "export interface Store { get(k: string): string; }",
        "export abstract class BaseWorker { abstract run(): void; }",
        "export class MemStore implements Store { get(k: string) { return k; } }",
        "class WorkerImpl extends BaseWorker { run() {} }",
        "export function execute(x: number): boolean { return x > 0; }",
        "export const VERSION = '1.0';",
      ].join("\n"),
    );

    expect(facts.language).toBe("typescript");
    expect(facts.imports).toEqual([
      { specifier: "./auth.js", importedNames: ["verify", "helper"] },
      { specifier: "../types.js", importedNames: ["Token"] },
      { specifier: "./ns.js", importedNames: ["*"] },
    ]);
    expect(facts.exports.map((e) => [e.name, e.kind])).toEqual([
      ["Store", "interface"],
      ["BaseWorker", "class"],
      ["MemStore", "class"],
      ["execute", "function"],
      ["VERSION", "variable"],
    ]);
    expect(facts.abstractions).toEqual([
      { name: "Store", kind: "interface" },
      { name: "BaseWorker", kind: "abstract-class" },
    ]);
    expect(facts.implementations).toEqual([
      { targetName: "Store", implementorName: "MemStore" },
      { targetName: "BaseWorker", implementorName: "WorkerImpl" },
    ]);
  });

  it("parses TSX, JavaScript, Python, and Go via tree-sitter", async () => {
    const parser = await createTreeSitterCodeParser();

    const tsx = parser.parse(
      "src/Card.tsx",
      'import { Badge } from "./Badge";\nexport function Card() { return <Badge />; }\n',
    );
    expect(tsx.language).toBe("tsx");
    expect(tsx.imports).toEqual([{ specifier: "./Badge", importedNames: ["Badge"] }]);
    expect(tsx.exports[0]?.name).toBe("Card");

    const js = parser.parse(
      "src/util.mjs",
      'import def from "./dep.js";\nexport function greet(name) { return def + name; }\n',
    );
    expect(js.language).toBe("javascript");
    expect(js.imports).toEqual([{ specifier: "./dep.js", importedNames: ["default"] }]);
    expect(js.exports[0]?.name).toBe("greet");

    const py = parser.parse(
      "pkg/api.py",
      [
        "from ..auth.token import verify as v",
        "def public_api(x: int) -> bool:",
        "    return True",
        "def _private():",
        "    pass",
        "class Repo(ABC):",
        "    pass",
        "class SqlRepo(Repo):",
        "    pass",
      ].join("\n"),
    );
    expect(py.language).toBe("python");
    expect(py.imports).toEqual([{ specifier: "..auth.token", importedNames: ["verify"] }]);
    expect(py.exports.map((e) => e.name)).toEqual(["public_api", "Repo", "SqlRepo"]);
    expect(py.abstractions).toEqual([{ name: "Repo", kind: "abstract-class" }]);
    expect(py.implementations).toEqual([{ targetName: "Repo", implementorName: "SqlRepo" }]);

    const go = parser.parse(
      "cmd/app/main.go",
      [
        "package main",
        "import (",
        '  "fmt"',
        '  "github.com/org/repo/internal/auth"',
        ")",
        "type Checker interface { Check() bool }",
        "func Run(port int) error { return nil }",
        "func internal() {}",
      ].join("\n"),
    );
    expect(go.language).toBe("go");
    expect(go.imports.map((i) => i.specifier)).toEqual([
      "fmt",
      "github.com/org/repo/internal/auth",
    ]);
    expect(go.exports.map((e) => e.name)).toEqual(["Checker", "Run"]);
    expect(go.abstractions).toEqual([{ name: "Checker", kind: "interface" }]);
  });

  it("falls back to regex parsing for unsupported extensions like Rust and never throws on malformed code", async () => {
    const tsParser = await createTreeSitterCodeParser();
    const rust = tsParser.parse(
      "src/lib.rs",
      [
        "use crate::auth::token::{verify, decode};",
        "pub trait Storage { fn get(&self) -> i32; }",
        "pub struct Mem;",
        "impl Storage for Mem { fn get(&self) -> i32 { 1 } }",
        "pub fn serve(port: u16) -> bool { true }",
      ].join("\n"),
    );
    expect(rust.language).toBe("fallback");
    expect(rust.imports).toEqual([
      { specifier: "crate::auth::token", importedNames: ["verify", "decode"] },
    ]);
    expect(rust.exports.map((e) => e.name)).toEqual(["Storage", "Mem", "serve"]);
    expect(rust.abstractions).toEqual([{ name: "Storage", kind: "trait" }]);
    expect(rust.implementations).toEqual([{ targetName: "Storage", implementorName: "Mem" }]);

    const regexOnly = createRegexCodeParser();
    expect(() => regexOnly.parse("bad.unknown", "function ((( {{{ ;;;")).not.toThrow();
    expect(() => tsParser.parse("bad.ts", "export function ((( {{{ ;;;")).not.toThrow();
  });

  it("clears cached async parser init promise on rejection so subsequent calls can recover", async () => {
    let attempts = 0;
    const getParser = createCachedAsyncFactory(async () => {
      attempts += 1;
      if (attempts === 1) {
        throw new Error("transient WASM load error");
      }
      return { id: attempts };
    });

    await expect(getParser()).rejects.toThrow("transient WASM load error");
    const firstSuccess = await getParser();
    const secondSuccess = await getParser();
    expect(firstSuccess).toEqual({ id: 2 });
    expect(secondSuccess).toBe(firstSuccess);
    expect(attempts).toBe(2);
  });

  it("treats side-effect and empty imports as importing no symbols (not wildcard) in both tree-sitter and regex fallback (R10/R11)", async () => {
    const tsParser = await createTreeSitterCodeParser();
    const regexParser = createRegexCodeParser();

    const code = [
      'import "./setup.js";',
      'import {} from "./empty.js";',
      'import * as ns from "./ns.js";',
      'export * from "./barrel.js";',
    ].join("\n");

    expect(tsParser.parse("src/app.ts", code).imports).toEqual([
      { specifier: "./setup.js", importedNames: [] },
      { specifier: "./empty.js", importedNames: [] },
      { specifier: "./ns.js", importedNames: ["*"] },
      { specifier: "./barrel.js", importedNames: ["*"] },
    ]);

    expect(regexParser.parse("src/app.custom", code).imports).toEqual([
      { specifier: "./setup.js", importedNames: [] },
      { specifier: "./empty.js", importedNames: [] },
      { specifier: "./ns.js", importedNames: ["*"] },
      { specifier: "./barrel.js", importedNames: ["*"] },
    ]);
  });

  it("falls back to regex parser when tree-sitter initialization rejects (R9)", async () => {
    const parser = await resolveCodeParser(undefined, async () => {
      throw new Error("WASM init failed");
    });
    const parsed = parser.parse("src/a.ts", 'import { x } from "./b.js";\nexport const y = x;\n');
    expect(parsed.language).toBe("fallback");
    expect(parsed.imports).toEqual([{ specifier: "./b.js", importedNames: ["x"] }]);
  });
});
