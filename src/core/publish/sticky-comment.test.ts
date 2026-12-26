import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { InMemoryIssueComments } from "../../../tests/support/fakes/index.js";
import type { FactRiskSignal, Narrative } from "../schemas/index.js";
import {
  buildStickyComment,
  escapeMarkdownText,
  STICKY_COMMENT_MARKER,
  upsertStickyComment,
} from "./sticky-comment.js";
import type { PublishableBoard } from "./targets.js";

const evidence = [{ path: "src/render.ts", startLine: 1, endLine: 40 }];

const narrative: Narrative = {
  schemaVersion: 2,
  summary: {
    headline: "Boards now reach reviewers from the pull request.",
    why: "Reviewers need the board where they review",
    approach: "Publish to Pages",
    what: "Adds a publish step",
    userImpact: { hasImpact: true, description: "Reviewers open a link" },
    evidence,
  },
  asIsToBe: [
    {
      topic: "Delivery",
      asIs: "Boards stayed on the author's machine.",
      toBe: "Boards are linked from the pull request.",
      evidence,
      verification: { status: "uncovered" },
    },
    {
      topic: "Comment",
      asIs: "No comment existed.",
      toBe: "One comment is kept up to date.",
      evidence,
      verification: { status: "covered", evidence: [{ path: "src/render.test.ts" }] },
    },
  ],
  discrepancies: {
    unexplainedChanges: [{ description: "Changes the theme", evidence }],
    unimplementedClaims: [
      { description: "Cleans up closed PRs", evidence: [] },
      { description: "Skips drafts", evidence: [] },
    ],
  },
  readingGuide: {
    startingPoints: [{ path: "src/render.ts", reason: "Entry" }],
    fileSummaries: [{ path: "src/render.ts", summary: "Publishes boards" }],
  },
  risks: [],
};

const common = { evidence: [], hardToReverse: false };

function boardOf(options: {
  narrative: Narrative | null;
  risks?: Array<FactRiskSignal>;
}): PublishableBoard {
  const degraded = options.narrative === null;
  return {
    schemaVersion: 3,
    generatedAt: "2026-12-20T00:00:00.000Z",
    generation: degraded
      ? { mode: "facts-only", generator: "behavvy-cli" }
      : { mode: "auto", generator: "claude-code-action", model: "claude-test" },
    degraded,
    ...(degraded ? { degradedReason: "No narrative was supplied." } : {}),
    facts: {
      schemaVersion: 3,
      change: {
        repo: "example/app",
        pullRequest: {
          number: 83,
          title: "Publish boards",
          body: "",
        },
        baseSha: "aaaa1111",
        headSha: "0123456789abcdef",
      },
      files: [
        {
          path: "src/render.ts",
          status: "modified",
          additions: 40,
          deletions: 0,
          classification: "included",
          changedLineRanges: [{ start: 1, end: 40 }],
        },
      ],
      verificationFiles: ["src/render.test.ts"],
      risks: options.risks ?? [],
      coverage: {
        unjudged: [],
        repository: { depth: "head-and-base", sourcesRead: 1, sourcesTotal: 1 },
      },
      stats: {
        totalFiles: 1,
        includedFiles: 1,
        excludedFiles: 0,
        totalAdditions: 40,
        totalDeletions: 0,
        truncated: false,
      },
    },
    narrative: options.narrative,
  };
}

const ref = { repo: "example/app", prNumber: 83 };

describe("buildStickyComment", () => {
  it("leads with the marker and gives the gist, the signals, the board link and the commit", () => {
    const body = buildStickyComment(
      boardOf({
        narrative,
        risks: [
          { ...common, kind: "ci-deploy", severity: "high", constraint: "ci-deploy" },
          {
            ...common,
            kind: "db-migration",
            severity: "high",
            path: "db/1.sql",
            constraint: "data-structure",
            hardToReverse: true,
          },
          {
            ...common,
            kind: "test-deletion",
            severity: "medium",
            path: "a.test.ts",
            deletedImplementations: [],
          },
        ],
      }),
      { boardUrl: "https://example.github.io/app/pr-83/", language: "en" },
    );

    expect(body.startsWith(`${STICKY_COMMENT_MARKER}\n`)).toBe(true);
    expect(body).toContain("> Boards now reach reviewers from the pull request\\.");
    expect(body).toContain("- Behavior changes without a cited test: 1");
    expect(body).toContain("- Changes the purpose does not explain: 1");
    expect(body).toContain("- Described changes not implemented: 2");
    expect(body).toContain("- Specification and constraint changes: 2 (1 hard to reverse)");
    expect(body).toContain("- Changes to verification itself: 1");
    expect(body).toContain("  - CI or deployment configuration changed");
    expect(body).toContain("  - Database migration or schema changed");
    expect(body).not.toContain("  - Test file deleted");
    expect(body).toContain("[Open the board](https://example.github.io/app/pr-83/)");
    expect(body).toContain("`0123456`");
    expect(body).toContain("claude\\-test");
  });

  it("words the signals in the language of the comment", () => {
    const risks: Array<FactRiskSignal> = [
      { ...common, kind: "auth-permission", severity: "high", path: "src/auth" },
    ];
    const listed = (language?: "en" | "ja") =>
      buildStickyComment(boardOf({ narrative, risks }), language ? { language } : {});
    expect(listed("en")).toContain("Authentication or permission path changed");
    expect(listed("ja")).toContain("認証または権限に関わるファイルを変更");
    expect(listed("ja")).not.toContain("Authentication");
  });

  it("says the board is facts only and drops the narrative counts when there is no narrative", () => {
    const body = buildStickyComment(boardOf({ narrative: null }), { language: "en" });

    expect(body).toContain(
      "> Degraded board (facts only, no narrative): No narrative was supplied\\.",
    );
    expect(body).not.toContain("without a cited test");
    expect(body).toContain("- Specification and constraint changes: 0 (0 hard to reverse)");
  });

  it("links the artifact with how to open it, and drops links that are not http(s)", () => {
    const body = buildStickyComment(boardOf({ narrative }), {
      boardUrl: "javascript:alert(1)",
      artifactUrl: "https://github.com/example/app/actions/runs/1/artifacts/2",
      language: "ja",
    });

    expect(body).not.toContain("javascript:");
    expect(body).not.toContain("ボードを開く");
    expect(body).toContain("[Artifact](https://github.com/example/app/actions/runs/1/artifacts/2)");
    expect(body).toContain("index.html");
  });

  it("lists at most five high-severity signals and counts the rest", () => {
    const risks = Array.from(
      { length: 7 },
      (_, index): FactRiskSignal => ({
        ...common,
        kind: "auth-permission",
        severity: "high",
        path: `src/auth${index}`,
      }),
    );
    const body = buildStickyComment(boardOf({ narrative, risks }), { language: "en" });

    expect(body).toContain("src/auth4");
    expect(body).not.toContain("src/auth5");
    expect(body).toContain("  - … +2");
  });
});

describe("escapeMarkdownText", () => {
  it.each([
    ["an HTML tag", "<img src=x onerror=alert(1)>", "&lt;img src=x onerror=alert\\(1\\)&gt;"],
    ["a link", "[click](https://evil.example)", "\\[click\\]\\(https:\u200b//evil\\.example\\)"],
    [
      "an image",
      "![x](https://evil.example/a.png)",
      "\\!\\[x\\]\\(https:\u200b//evil\\.example/a\\.png\\)",
    ],
    ["a mention", "ping @octocat", "ping @\u200boctocat"],
    ["an issue reference", "fixes #12", "fixes #\u200b12"],
    ["emphasis and code", "*a* _b_ `c`", "\\*a\\* \\_b\\_ \\`c\\`"],
    ["a block on a new line", "ok\n# Heading\n- item", "ok #\u200b Heading \\- item"],
    ["an entity", "&lt;", "&amp;lt;"],
    ["a comment close", "--> <!--", "\\-\\-&gt; &lt;\\!\\-\\-"],
    ["a GH- reference", "GH-12 gh-3", "GH\\-\u200b12 gh\\-\u200b3"],
    [
      "an advisory ID",
      "GHSA-jfh8-c2jp-5v3q CVE-2021-44228",
      "GHSA\\-\u200bjfh8\\-c2jp\\-5v3q CVE\\-\u200b2021\\-44228",
    ],
    ["a short commit SHA", "f9e6411", "f9e641\u200b1"],
    [
      "a full commit SHA",
      "f9e6411b614c5aaeb9eac51e7f8b80037c7eb896",
      "f9e641\u200b1b614c\u200b5aaeb9\u200beac51e\u200b7f8b80\u200b037c7e\u200bb896",
    ],
    ["an advisory ID right after a broken SHA", "abcdefCVE-1", "abcdef\u200bCVE\\-\u200b1"],
    ["math", "$x$ $$y$$", "\u200b$x\u200b$ \u200b$\u200b$y\u200b$\u200b$"],
    ["a task box", "[ ] a [x] b", "\\[\u200b \\] a \\[\u200bx\\] b"],
  ])("neutralizes %s", (_name, input, expected) => {
    expect(escapeMarkdownText(input, 500)).toBe(expected);
  });

  it.each([
    ["words", "high-level through-put"],
    ["a file path", "src/core/index"],
    ["six hex digits", "abcdef 123456"],
  ])("adds no break to %s", (_name, input) => {
    expect(escapeMarkdownText(input, 500)).not.toContain("\u200b");
  });

  it("clips long text to the limit, counting code points", () => {
    expect(escapeMarkdownText("あいうえお", 3)).toBe("あい…");
    expect(escapeMarkdownText("あいう", 3)).toBe("あいう");
  });

  it("never leaves a raw tag, link bracket, line break or live mention in any text", () => {
    fc.assert(
      fc.property(fc.string({ unit: "grapheme-ascii", maxLength: 200 }), (text) => {
        const escaped = escapeMarkdownText(text, 1000);
        expect(escaped).not.toMatch(/[<>\n\r]/);
        expect(escaped).not.toMatch(/(?<!\\)[[\]()]/);
        expect(escaped).not.toMatch(/[@#][^\u200b]/);
      }),
      { seed: 83, numRuns: 500 },
    );
  });
});

describe("upsertStickyComment", () => {
  const body = (text: string) => `${STICKY_COMMENT_MARKER}\n${text}\n`;

  it("creates the comment once, then updates it in place, and leaves an identical body alone", async () => {
    const comments = new InMemoryIssueComments();

    const created = await upsertStickyComment(comments, ref, body("first"));
    const updated = await upsertStickyComment(comments, ref, body("second"));
    const unchanged = await upsertStickyComment(comments, ref, body("second"));

    expect(created.action).toBe("created");
    expect(updated).toEqual({ action: "updated", commentId: created.commentId });
    expect(unchanged).toEqual({ action: "unchanged", commentId: created.commentId });
    expect(comments.comments(ref)).toEqual([
      {
        id: created.commentId,
        body: body("second"),
        author: "github-actions[bot]",
        trustedAuthor: true,
      },
    ]);
  });

  it("leaves the marker of someone the repository does not trust alone, and keeps its own", async () => {
    const comments = new InMemoryIssueComments("github-actions[bot]", { knowsCurrentUser: false });
    const planted = comments.seed(ref, {
      body: body("planted"),
      author: "stranger",
      trustedAuthor: false,
    });

    const first = await upsertStickyComment(comments, ref, body("first"));
    const second = await upsertStickyComment(comments, ref, body("second"));

    expect(first.action).toBe("created");
    expect(second).toEqual({ action: "updated", commentId: first.commentId });
    expect(comments.comments(ref)[0]).toEqual(planted);
    expect(comments.comments(ref)).toHaveLength(2);
  });

  it("overwrites the comment another trusted author published", async () => {
    const comments = new InMemoryIssueComments("me");
    const teammate = comments.seed(ref, {
      body: body("theirs"),
      author: "teammate",
      trustedAuthor: true,
    });

    const result = await upsertStickyComment(comments, ref, body("mine"));

    expect(result).toEqual({ action: "updated", commentId: teammate.id });
    expect(comments.comments(ref)).toHaveLength(1);
  });

  it("overwrites its own comment even when the repository does not trust its author", async () => {
    const comments = new InMemoryIssueComments("contributor", { trustedAuthor: false });
    comments.seed(ref, { body: body("planted"), author: "stranger", trustedAuthor: false });

    const first = await upsertStickyComment(comments, ref, body("first"));
    const second = await upsertStickyComment(comments, ref, body("second"));

    expect(first.action).toBe("created");
    expect(second).toEqual({ action: "updated", commentId: first.commentId });
  });

  it("does not take a deleted user's comment for its own when the token has no known user", async () => {
    const comments = new InMemoryIssueComments("github-actions[bot]", { knowsCurrentUser: false });
    comments.seed(ref, { body: body("orphan"), trustedAuthor: false });

    expect((await upsertStickyComment(comments, ref, body("ours"))).action).toBe("created");
  });

  it("does not take over a comment by someone else or one that only quotes the marker", async () => {
    const comments = new InMemoryIssueComments();
    const pasted = comments.seed(ref, {
      body: body("pasted"),
      author: "someone",
      trustedAuthor: true,
    });
    const quoted = comments.seed(ref, {
      body: `see ${STICKY_COMMENT_MARKER}`,
      author: "github-actions[bot]",
      trustedAuthor: true,
    });

    const result = await upsertStickyComment(comments, ref, body("ours"), {
      author: "github-actions[bot]",
    });

    expect(result.action).toBe("created");
    expect(comments.comments(ref).filter((c) => c.id === pasted.id || c.id === quoted.id)).toEqual([
      pasted,
      quoted,
    ]);
  });

  it("keeps exactly one comment holding the latest body over any sequence of runs", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.string({ maxLength: 20 }), { minLength: 1, maxLength: 6 }),
        async (texts) => {
          const comments = new InMemoryIssueComments();
          for (const text of texts) {
            await upsertStickyComment(comments, ref, body(text), { author: "github-actions[bot]" });
          }
          expect(comments.comments(ref).map((c) => c.body)).toEqual([body(texts.at(-1) ?? "")]);
        },
      ),
      { seed: 83, numRuns: 100 },
    );
  });

  it("refuses a body without the marker, which could never be found again", async () => {
    await expect(upsertStickyComment(new InMemoryIssueComments(), ref, "hello")).rejects.toThrow(
      /marker/,
    );
  });
});

describe("buildStickyComment on an unsafe board", () => {
  it("refuses a commit SHA that could leave its code span", () => {
    const board = boardOf({ narrative: null });
    board.facts.change.headSha = "abc`<b>";

    expect(() => buildStickyComment(board)).toThrow(/Unsafe commit SHA/);
  });
});
