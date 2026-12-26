const HTML_ESCAPES: ReadonlyMap<string, string> = new Map([
  ["&", "&amp;"],
  ["<", "&lt;"],
  [">", "&gt;"],
  ['"', "&quot;"],
  ["'", "&#39;"],
]);

const SAFE_HTTP_URL_PREFIX = /^https?:\/\/[^\s/?#]/i;

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (ch) => HTML_ESCAPES.get(ch) as string);
}

/** Escapes text the AI wrote and shows its inline code, the only Markdown it is read for. */
export function renderInlineCode(text: string): string {
  // Escaping first is what makes this safe: the tags added here are the only ones in the result.
  return escapeHtml(text).replace(/(?<!`)`([^`]+)`(?!`)/g, "<code>$1</code>");
}

export function isSafeHttpUrl(url: string | undefined): url is string {
  if (url === undefined || !SAFE_HTTP_URL_PREFIX.test(url)) {
    return false;
  }
  try {
    new URL(url);
    return true;
  } catch {
    return false;
  }
}

/**
 * Whether a link is an http(s) URL or a path that starts with "./" or "../". Other relative links
 * are refused because browsers read some of them as another host ("//host") or as a scheme.
 */
export function isSafeLink(link: string): boolean {
  return link.startsWith("./") || link.startsWith("../") || isSafeHttpUrl(link);
}
