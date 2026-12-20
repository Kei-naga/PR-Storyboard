import oracles from "@tanstack/eslint-plugin-oracles";
import tsParser from "@typescript-eslint/parser";

// Decisions from docs/adr that a lint rule can enforce. Messages follow the safety gate's
// format: the problem, then "Fix:", then "See:" the decision record.
const rule = (problem, fix, adr) => `${problem} Fix: ${fix} See: docs/adr/${adr}.md`;

const CORE_ADR = "0004-shared-core-and-packaging";
const OUTPUT_ADR = "0003-untrusted-ai-output";
const TEST_ADR = "0010-test-strategy";

// Names through which code can reach a global without writing it bare.
const GLOBAL_OBJECTS = ["globalThis", "global", "window", "self"];

const NETWORK_MODULES = ["@octokit/*", "node:http", "node:https", "node:net", "node:tls", "undici"];

const coreStaysInward = {
  regex: "^(\\.\\./)+(cli|mcp|server)(/|$)",
  message: rule(
    "Core must not depend on the CLI, MCP, or server layers.",
    "Move the shared logic into src/core and let the outer layer call it.",
    CORE_ADR,
  ),
};

const coreUsesPorts = rule(
  "Core reaches external services only through a port.",
  "Declare the capability in src/core/ports and implement it in an adapter under src/core/scm.",
  CORE_ADR,
);

const htmlSink = rule(
  "This parses a string as HTML or code, so untrusted board text could execute.",
  "Use textContent, setAttribute, or classList, and render markup through the escaping helpers.",
  OUTPUT_ADR,
);

const testsStayOffline = rule(
  "Regular checks must not reach real services.",
  "Inject a fake or recorded fetch (see tests/contract); only tests/e2e may connect.",
  TEST_ADR,
);

export default [
  {
    ignores: ["dist/**", "coverage/**", "node_modules/**", ".oracle-gaps-*/**"],
  },
  {
    files: [
      "**/*oracle*.ts",
      "**/*oracle*.tsx",
      "oracles/**/*.ts",
      "src/**/*.ts",
      "src/**/*.tsx",
      "tests/**/*.ts",
    ],
    languageOptions: {
      parser: tsParser,
    },
  },
  oracles.configs.recommended,
  oracles.configs.production,

  // A later block that sets a rule replaces its options for the files both blocks match, so
  // the blocks below set each rule on separate files. The tests/e2e block is the one deliberate
  // overlap: it turns the test rules off.
  {
    files: ["src/core/**/*.ts"],
    ignores: ["src/core/scm/**", "**/*.test.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        { patterns: [coreStaysInward, { group: NETWORK_MODULES, message: coreUsesPorts }] },
      ],
      "no-restricted-globals": ["error", { name: "fetch", message: coreUsesPorts }],
      "no-restricted-properties": [
        "error",
        ...GLOBAL_OBJECTS.map((object) => ({ object, property: "fetch", message: coreUsesPorts })),
      ],
    },
  },
  {
    files: ["src/core/scm/**/*.ts"],
    ignores: ["**/*.test.ts"],
    rules: {
      "no-restricted-imports": ["error", { patterns: [coreStaysInward] }],
    },
  },
  {
    files: ["src/**/*.ts"],
    ignores: ["**/*.test.ts"],
    rules: {
      "no-restricted-syntax": [
        "error",
        { selector: "MemberExpression[property.name=/^(inner|outer)HTML$/]", message: htmlSink },
        {
          selector: "CallExpression[callee.property.name='insertAdjacentHTML']",
          message: htmlSink,
        },
        {
          selector:
            "CallExpression[callee.property.name=/^write/]:matches([callee.object.name='document'], [callee.object.property.name='document'])",
          message: htmlSink,
        },
        { selector: "CallExpression[callee.name='eval']", message: htmlSink },
        {
          selector: ":matches(NewExpression, CallExpression)[callee.name='Function']",
          message: htmlSink,
        },
        {
          selector: `:matches(NewExpression, CallExpression)[callee.object.name=/^(${GLOBAL_OBJECTS.join("|")})$/][callee.property.name=/^(eval|Function)$/]`,
          message: htmlSink,
        },
        // Function`…` builds a function from the template text; eval`…` just returns its array.
        {
          selector: `TaggedTemplateExpression:matches([tag.name='Function'], [tag.object.name=/^(${GLOBAL_OBJECTS.join("|")})$/][tag.property.name='Function'])`,
          message: htmlSink,
        },
      ],
    },
  },
  {
    files: ["tests/**/*.ts", "src/**/*.test.ts", "oracles/**/*.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        { patterns: [{ group: NETWORK_MODULES, message: testsStayOffline }] },
      ],
      "no-restricted-syntax": [
        "error",
        {
          selector:
            // Nested :has, not `:has(> A > B)`: esquery 1.7 matches nothing with a chained child path.
            "NewExpression[callee.name=/^(GitHubScmClient|GitHubIssueComments)$/]:not(:has(> ObjectExpression:has(> Property:matches([key.name='fetch'], [key.value='fetch']))))",
          message: testsStayOffline,
        },
      ],
    },
  },
  {
    files: ["tests/e2e/**/*.ts"],
    rules: { "no-restricted-imports": "off", "no-restricted-syntax": "off" },
  },
];
