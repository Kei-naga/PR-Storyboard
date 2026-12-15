import { existsSync } from "node:fs";
import path from "node:path";
import { ESLint } from "eslint";
import { describe, expect, it } from "vitest";

const REPO_ROOT = process.cwd();
const eslint = new ESLint({ cwd: REPO_ROOT, overrideConfigFile: "eslint.oracle.config.mjs" });

async function messages(filePath: string, code: string): Promise<string[]> {
  const [result] = await eslint.lintText(code, { filePath: path.join(REPO_ROOT, filePath) });
  return (result?.messages ?? []).map((m) => m.message);
}

const cases: { adr: string; file: string; bad: string; good: string; goodFile?: string }[] = [
  {
    adr: "docs/adr/0004-shared-core-and-packaging.md",
    file: "src/core/render/probe.ts",
    bad: 'import { run } from "../../cli/run.js";\nrun();\n',
    good: 'import { escapeHtml } from "./escape.js";\nescapeHtml("");\n',
  },
  {
    adr: "docs/adr/0004-shared-core-and-packaging.md",
    file: "src/core/analyze/probe.ts",
    bad: 'import { Octokit } from "@octokit/rest";\nnew Octokit();\n',
    good: 'import { Octokit } from "@octokit/rest";\nnew Octokit();\n',
    goodFile: "src/core/scm/probe.ts",
  },
  {
    adr: "docs/adr/0004-shared-core-and-packaging.md",
    file: "src/core/collect/probe.ts",
    bad: 'await fetch("https://api.github.com");\n',
    good: "await Promise.resolve();\n",
  },
  {
    adr: "docs/adr/0003-untrusted-ai-output.md",
    file: "src/core/render/probe.ts",
    bad: 'document.body.innerHTML = "<b>x</b>";\n',
    good: 'document.body.textContent = "<b>x</b>";\n',
  },
  {
    adr: "docs/adr/0003-untrusted-ai-output.md",
    file: "src/core/render/probe.ts",
    bad: 'document.body.insertAdjacentHTML("beforeend", "<b>x</b>");\n',
    good: 'document.body.setAttribute("data-x", "<b>x</b>");\n',
  },
  {
    adr: "docs/adr/0003-untrusted-ai-output.md",
    file: "src/mcp/probe.ts",
    bad: 'new Function("return 1")();\n',
    good: "(() => 1)();\n",
  },
  {
    adr: "docs/adr/0003-untrusted-ai-output.md",
    file: "src/core/render/probe.ts",
    bad: 'globalThis.eval("1");\n',
    good: "globalThis.structuredClone({});\n",
  },
  {
    adr: "docs/adr/0003-untrusted-ai-output.md",
    file: "src/cli/probe.ts",
    bad: 'new window.Function("return 1")();\n',
    good: 'new window.URL("https://example.com");\n',
  },
  {
    adr: "docs/adr/0003-untrusted-ai-output.md",
    file: "src/core/render/probe.ts",
    bad: "Function`return 1`();\n",
    good: "String.raw`return 1`;\n",
  },
  {
    adr: "docs/adr/0003-untrusted-ai-output.md",
    file: "src/server/probe.ts",
    bad: "globalThis.Function`return 1`();\n",
    good: "globalThis.String.raw`return 1`;\n",
  },
  {
    adr: "docs/adr/0003-untrusted-ai-output.md",
    file: "src/mcp/probe.ts",
    bad: 'global.eval("1");\n',
    good: "global.structuredClone({});\n",
  },
  {
    adr: "docs/adr/0003-untrusted-ai-output.md",
    file: "src/core/render/probe.ts",
    bad: 'window.document.write("<b>x</b>");\n',
    good: 'window.document.title = "x";\n',
  },
  {
    adr: "docs/adr/0004-shared-core-and-packaging.md",
    file: "src/core/analyze/probe.ts",
    bad: 'await global.fetch("https://api.github.com");\n',
    good: "global.setTimeout(() => {}, 0);\n",
  },
  {
    adr: "docs/adr/0004-shared-core-and-packaging.md",
    file: "src/core/collect/probe.ts",
    bad: 'await globalThis.fetch("https://api.github.com");\n',
    good: "globalThis.setTimeout(() => {}, 0);\n",
  },
  {
    adr: "docs/adr/0010-test-strategy.md",
    file: "tests/acceptance/collect/probe.test.ts",
    bad: 'import https from "node:https";\nhttps.get("https://api.github.com");\n',
    good: 'import path from "node:path";\npath.join("a");\n',
  },
  {
    adr: "docs/adr/0010-test-strategy.md",
    file: "tests/contract/probe.test.ts",
    bad: 'new GitHubScmClient({ token: "t" });\n',
    good: 'new GitHubScmClient({ token: "t", fetch: recordedFetch });\n',
  },
  {
    adr: "docs/adr/0010-test-strategy.md",
    file: "oracles/collect/probe.oracle.test.ts",
    bad: "new GitHubScmClient();\n",
    good: "new GitHubScmClient({ fetch });\n",
  },
];

describe("lint rules that enforce ADR decisions", () => {
  it.each(cases)("$file rejects a violation of $adr with a fix and the ADR path", async (c) => {
    const found = await messages(c.file, c.bad);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatch(/ Fix: \S.* See: docs\/adr\/\S+\.md$/);
    expect(found[0]).toContain(`See: ${c.adr}`);
    expect(existsSync(path.join(REPO_ROOT, c.adr))).toBe(true);
  });

  it.each(cases)("$file accepts the compliant form", async (c) => {
    expect(await messages(c.goodFile ?? c.file, c.good)).toEqual([]);
  });

  it.each([
    ["nested under another option", "new GitHubScmClient({ request: { fetch } });\n", 1],
    ["hidden in a variable", "new GitHubScmClient(options);\n", 1],
    ["hidden in a spread", "new GitHubScmClient({ ...base });\n", 1],
    ["given directly", "new GitHubScmClient({ token: 't', fetch: recordedFetch });\n", 0],
    ["given with a quoted key", 'new GitHubScmClient({ "fetch": recordedFetch });\n', 0],
  ])("a test GitHubScmClient with fetch %s", async (_, code, count) => {
    expect(await messages("tests/contract/probe.test.ts", code)).toHaveLength(count);
  });

  it("leaves end-to-end tests free to reach real services", async () => {
    expect(await messages("tests/e2e/probe.test.ts", "new GitHubScmClient();\n")).toEqual([]);
  });
});
