import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { escapeHtml, isSafeHttpUrl, renderInlineCode } from "./sanitize.js";

const ENTITIES: Readonly<Record<string, string>> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

describe("escapeHtml", () => {
  it("escapes every HTML special character in one pass", () => {
    expect(escapeHtml(`<a href="x" title='y'>&amp;</a>`)).toBe(
      "&lt;a href=&quot;x&quot; title=&#39;y&#39;&gt;&amp;amp;&lt;/a&gt;",
    );
  });

  it("replaces each special character with its entity and keeps every other character", () => {
    const text = fc.string({
      unit: fc.oneof(
        fc.constantFrom(...Object.keys(ENTITIES)),
        fc.string({ unit: "binary", minLength: 1, maxLength: 1 }),
      ),
    });
    fc.assert(
      fc.property(text, (input) => {
        const expected = [...input].map((ch) => ENTITIES[ch] ?? ch).join("");
        expect(escapeHtml(input)).toBe(expected);
        expect(escapeHtml(input)).not.toMatch(/[<>"']/);
      }),
      { seed: 42, numRuns: 500 },
    );
  });
});

describe("renderInlineCode", () => {
  it.each([
    ["a code span", "Call `run()` first", "Call <code>run()</code> first"],
    ["several code spans", "`a` and `b`", "<code>a</code> and <code>b</code>"],
    ["markup inside a code span", "`<b>`", "<code>&lt;b&gt;</code>"],
    ["markup around a code span", "<i>`a`</i>", "&lt;i&gt;<code>a</code>&lt;/i&gt;"],
    ["a backtick without a partner", "a ` b", "a ` b"],
    ["an empty pair", "a `` b", "a `` b"],
    ["a longer fence", "```a```", "```a```"],
    ["text without backticks", "a & b", "a &amp; b"],
  ])("renders %s", (_name, input, expected) => {
    expect(renderInlineCode(input)).toBe(expected);
  });

  it("adds nothing to the escaped text but code tags in place of backticks", () => {
    const text = fc.string({
      unit: fc.constantFrom("`", "a", " ", ...Object.keys(ENTITIES), "<code>", "</code>"),
    });
    fc.assert(
      fc.property(text, (input) => {
        const html = renderInlineCode(input);
        expect(html.replace(/<\/?code>/g, "`")).toBe(escapeHtml(input));
        const tags = html.match(/<[^>]*>/g) ?? [];
        expect(tags).toEqual(tags.map((_, idx) => (idx % 2 === 0 ? "<code>" : "</code>")));
        expect(tags.length % 2).toBe(0);
      }),
      { seed: 42, numRuns: 500 },
    );
  });
});

describe("isSafeHttpUrl", () => {
  it.each([
    "https://github.com/example/app/pull/42",
    "http://storyboard.internal/pr/7",
    "http://[::1]:3000/pr/7",
    "HtTpS://github.com/example/app/pull/42",
  ])("accepts %s", (url) => {
    expect(isSafeHttpUrl(url)).toBe(true);
  });

  it.each([
    ["undefined", undefined],
    ["an empty string", ""],
    ["a bare scheme", "https://"],
    ["a space after the scheme", "https:// example.com"],
    ["a hostless path", "https:///path/7"],
    ["a hostless query", "https://?pr=7"],
    ["a hostless fragment", "https://#pr-7"],
    ["a port without a host", "https://:80/pr/7"],
    ["a space in the host", "https://bad host/pr/7"],
    ["leading whitespace", " https://github.com/example/app/pull/42"],
    ["a protocol-relative URL", "//github.com/example/app/pull/42"],
    ["javascript:", "javascript:alert(1)"],
    ["javascript: that looks like a host", "javascript://github.com/%0aalert(1)"],
    ["vbscript:", "vbscript:msgbox(1)"],
    ["data:", "data:text/html,<script>alert(1)</script>"],
    ["file:", "file:///etc/passwd"],
  ])("rejects %s", (_name, url) => {
    expect(isSafeHttpUrl(url)).toBe(false);
  });
});
