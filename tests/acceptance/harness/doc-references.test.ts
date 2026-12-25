import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  type AllowedBrokenReference,
  findBrokenDocReferences,
} from "../../support/doc-references.js";

const REPO_ROOT = process.cwd();

const REMOVED_BY_ADR_0001 = "ADR-0001 records the removal of this document";
const MOVED_BY_ADR_0034 = "ADR-0034 records where this script went";
const ALLOWED: AllowedBrokenReference[] = [
  ...["docs/DEVELOPMENT.md", "docs/PROCESS.md", "docs/HARNESS.md"].map((reference) => ({
    file: "docs/adr/0001-where-information-lives.md",
    reference,
    reason: REMOVED_BY_ADR_0001,
  })),
  ...[
    "docs/adr/0023-local-dogfooding-loop.md",
    "docs/adr/0024-publish-board-via-mcp.md",
    "docs/adr/0034-pr-create-hook-as-a-command.md",
  ].map((file) => ({
    file,
    reference: ".claude/hooks/storyboard-on-pr-create.mjs",
    reason: MOVED_BY_ADR_0034,
  })),
  ...["docs/adr/0023-local-dogfooding-loop.md", "docs/adr/0034-pr-create-hook-as-a-command.md"].map(
    (file) => ({
      file,
      reference: "scripts/storyboard-mcp.mjs",
      reason: MOVED_BY_ADR_0034,
    }),
  ),
];

const adr = (number: string, status = "Accepted", date = "2026-12-14") =>
  `# ADR-${number}: Title\n\n- ステータス: ${status}\n- 日付: ${date}\n\n## 文脈\n`;

const VALID_FIXTURE: Record<string, string> = {
  "AGENTS.md":
    "- Concept: `docs/CONCEPT.md`\n- Decisions: `docs/adr/` (ADR-0001)\n" +
    "- Settings: `.claude/settings.json`; a user's `.behavvy.yml` is not ours\n",
  ".claude/settings.json": "{}\n",
  "CLAUDE.md": "@AGENTS.md\n",
  "CONTRIBUTING.md": "See [ADR-0002](docs/adr/0002-second.md) and `oracles/**/*.oracle.test.ts`.\n",
  "docs/CONCEPT.md": "# Concept\n\n## 1. Goal\n\n### 1.1 Detail\n\n## 2. Problem\n",
  "docs/adr/0001-first.md": `${adr("0001")}See \`docs/CONCEPT.md\` §1.1 and §2.\n`,
  "docs/adr/0002-second.md": `${adr("0002")}See [the concept](../CONCEPT.md).\n`,
  // Beside the repository, so a pointer that escapes it would find a file there.
  "../outside.md": "# Outside\n",
  "oracles/area/law.oracle.test.ts":
    'const AUTHORITY =\n  "docs/CONCEPT.md §1; docs/adr/0002-second.md; Decision by a maintainer";\n',
};

const roots: string[] = [];

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function fixture(changes: Record<string, string | null> = {}): string {
  const parent = mkdtempSync(path.join(os.tmpdir(), "pr-storyboard-doc-refs-"));
  roots.push(parent);
  const root = path.join(parent, "repo");
  for (const [file, content] of Object.entries({ ...VALID_FIXTURE, ...changes })) {
    if (content === null) continue;
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), content);
  }
  return root;
}

describe("Documentation references", () => {
  it("every path, link, ADR number, and section cited by the guides, docs, and oracles resolves", () => {
    expect(findBrokenDocReferences(REPO_ROOT, ALLOWED)).toEqual([]);
  });

  it("accepts a fixture whose references all resolve, so the rejections below are not vacuous", () => {
    expect(findBrokenDocReferences(fixture())).toEqual([]);
  });

  it.each([
    [
      "a docs path inside a bare URL",
      { "AGENTS.md": "See https://github.com/org/repo/blob/main/docs/guide.md.\n" },
    ],
    [
      "a docs path inside an oracle's URL",
      { "oracles/area/law.oracle.test.ts": 'const URL = "https://example.com/docs/guide.md";\n' },
    ],
    [
      "a docs path inside a longer file path",
      {
        "oracles/area/law.oracle.test.ts":
          'const FILES = ["packages/docs/readme.md", "my-docs/a.md"];\n',
      },
    ],
    [
      "a docs path that resolves after normalization",
      { "oracles/area/law.oracle.test.ts": 'const AUTHORITY = "docs/../docs/CONCEPT.md §1";\n' },
    ],
  ])("accepts %s", (_name, changes) => {
    expect(findBrokenDocReferences(fixture(changes))).toEqual([]);
  });

  it.each([
    [
      "a docs path in an oracle that leaves the repository",
      { "oracles/area/law.oracle.test.ts": 'const AUTHORITY = "docs/../../outside.md";\n' },
      "oracles/area/law.oracle.test.ts:1: docs/../../outside.md points outside the repository",
    ],
    [
      "a missing path in a code span",
      { "AGENTS.md": "Read `docs/adr/0003-gone.md`.\n" },
      "AGENTS.md:1: docs/adr/0003-gone.md does not exist",
    ],
    [
      "a path whose case differs from the file",
      { "AGENTS.md": "Read `docs/concept.md`.\n" },
      "AGENTS.md:1: docs/concept.md does not exist",
    ],
    [
      "a removed root document",
      { "AGENTS.md": "Read `HARNESS.md`.\n" },
      "AGENTS.md:1: HARNESS.md does not exist",
    ],
    [
      "a missing path in a dot-directory",
      { "AGENTS.md": "Hooks: `.claude/hooks/`.\n" },
      "AGENTS.md:1: .claude/hooks/ does not exist",
    ],
    [
      "a directory reference that names a file",
      { "AGENTS.md": "Read `docs/CONCEPT.md/`.\n" },
      "AGENTS.md:1: docs/CONCEPT.md/ does not exist",
    ],
    [
      "a glob that matches no file",
      { "AGENTS.md": "Oracles: `oracles/**/*.law.ts`.\n" },
      "AGENTS.md:1: oracles/**/*.law.ts does not exist",
    ],
    [
      "a glob that only a file in a nested worktree matches",
      {
        "AGENTS.md": "Skills: `.claude/**/SKILL.md`.\n",
        ".claude/worktrees/feature/.git": "gitdir: ../../../.git/worktrees/feature\n",
        ".claude/worktrees/feature/.claude/skills/review/SKILL.md": "# Review\n",
      },
      "AGENTS.md:1: .claude/**/SKILL.md does not exist",
    ],
    [
      "a path inside a nested worktree",
      {
        "AGENTS.md": "Guide: `.claude/worktrees/feature/AGENTS.md`.\n",
        ".claude/worktrees/feature/.git": "gitdir: ../../../.git/worktrees/feature\n",
        ".claude/worktrees/feature/AGENTS.md": "# Guide\n",
      },
      "AGENTS.md:1: .claude/worktrees/feature/AGENTS.md does not exist",
    ],
    [
      "a Markdown link to a missing file",
      { "CONTRIBUTING.md": "\nSee [the guide](docs/guide.md).\n" },
      "CONTRIBUTING.md:2: docs/guide.md does not exist",
    ],
    [
      "a Markdown link that leaves the repository",
      { "CONTRIBUTING.md": "See [notes](../outside.md).\n" },
      "CONTRIBUTING.md:1: ../outside.md points outside the repository",
    ],
    [
      "a Markdown link that leaves the repository from a nested document",
      { "docs/adr/0002-second.md": `${adr("0002")}See [notes](../../../outside.md).\n` },
      "docs/adr/0002-second.md:7: ../../../outside.md points outside the repository",
    ],
    [
      "a code-span path that leaves the repository through a directory",
      { "AGENTS.md": "Read `docs/../../outside.md`.\n" },
      "AGENTS.md:1: docs/../../outside.md points outside the repository",
    ],
    [
      "an import that leaves the repository",
      { "CLAUDE.md": "@AGENTS.md\n@../outside.md\n" },
      "CLAUDE.md:2: ../outside.md points outside the repository",
    ],
    [
      "a missing import",
      { "CLAUDE.md": "@AGENTS.md\n@MISSING.md\n" },
      "CLAUDE.md:2: MISSING.md does not exist",
    ],
    [
      "a missing document in an oracle authority",
      { "oracles/area/law.oracle.test.ts": 'const AUTHORITY = "docs/adr/0009-gone.md";\n' },
      "oracles/area/law.oracle.test.ts:1: docs/adr/0009-gone.md does not exist",
    ],
    [
      "a section the cited document lacks",
      { "oracles/area/law.oracle.test.ts": 'const AUTHORITY = "docs/CONCEPT.md §1.2";\n' },
      "oracles/area/law.oracle.test.ts:1: docs/CONCEPT.md has no heading §1.2",
    ],
    [
      "a later section in the same paragraph that the document lacks",
      { "docs/adr/0002-second.md": `${adr("0002")}(\`docs/CONCEPT.md\` §1, same §3)\n` },
      "docs/adr/0002-second.md:7: docs/CONCEPT.md has no heading §3",
    ],
    [
      "a section with no document earlier in its paragraph",
      { "docs/adr/0002-second.md": `${adr("0002")}\`docs/CONCEPT.md\`\n\nSee §1.\n` },
      "docs/adr/0002-second.md:9: §1 names no document before it in its paragraph",
    ],
    [
      "an ADR number with no file",
      { "AGENTS.md": "As ADR-0007 decides.\n" },
      "AGENTS.md:1: ADR-0007 has no file in docs/adr/",
    ],
    [
      "an ADR file name that is not NNNN-kebab-case.md",
      { "docs/adr/0002-second.md": null, "docs/adr/0002_Second.md": adr("0002") },
      "docs/adr/0002_Second.md: file name is not NNNN-kebab-case.md",
    ],
    [
      "a gap in the ADR numbers",
      { "docs/adr/0002-second.md": null, "docs/adr/0003-third.md": adr("0003") },
      "docs/adr: ADR numbers are not consecutive from 0001",
    ],
    [
      "an ADR title whose number differs from the file name",
      { "docs/adr/0002-second.md": adr("0003") },
      'docs/adr/0002-second.md:1: title is not "# ADR-0002: <title>"',
    ],
    [
      "an ADR status other than Accepted or Superseded",
      { "docs/adr/0002-second.md": adr("0002", "Draft") },
      'docs/adr/0002-second.md: status is not "- ステータス: Accepted" or "Superseded by ADR-NNNN"',
    ],
    [
      "an ADR superseded by a missing ADR",
      { "docs/adr/0002-second.md": adr("0002", "Superseded by ADR-0009") },
      "docs/adr/0002-second.md: superseded by ADR-0009, which is not another ADR",
    ],
    [
      "an ADR superseded by itself",
      { "docs/adr/0002-second.md": adr("0002", "Superseded by ADR-0002") },
      "docs/adr/0002-second.md: superseded by ADR-0002, which is not another ADR",
    ],
    [
      "an ADR date that is not a calendar date",
      { "docs/adr/0002-second.md": adr("0002", "Accepted", "2026-02-30") },
      'docs/adr/0002-second.md: date is not "- 日付: YYYY-MM-DD"',
    ],
  ])("rejects %s", (_name, changes, problem) => {
    expect(findBrokenDocReferences(fixture(changes))).toContain(problem);
  });

  it("allows a listed broken reference, and rejects a listed one that is no longer broken", () => {
    const root = fixture({ "docs/adr/0002-second.md": `${adr("0002")}Removed \`docs/OLD.md\`.\n` });
    const allowed = [
      { file: "docs/adr/0002-second.md", reference: "docs/OLD.md", reason: "removed" },
    ];
    expect(findBrokenDocReferences(root, allowed)).toEqual([]);

    const stale = [{ file: "AGENTS.md", reference: "docs/CONCEPT.md", reason: "stale" }];
    expect(findBrokenDocReferences(fixture(), stale)).toEqual([
      "AGENTS.md: allowed broken reference docs/CONCEPT.md is not broken",
    ]);
  });
});
