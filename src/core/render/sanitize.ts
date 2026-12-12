const HTML_ESCAPES: ReadonlyMap<string, string> = new Map([
  ["&", "&amp;"],
  ["<", "&lt;"],
  [">", "&gt;"],
  ['"', "&quot;"],
  ["'", "&#39;"],
]);

const SAFE_HTTP_URL_PATTERN = /^https?:\/\/\S/i;

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (ch) => HTML_ESCAPES.get(ch) as string);
}

export function isSafeHttpUrl(url: string | undefined): url is string {
  return url !== undefined && SAFE_HTTP_URL_PATTERN.test(url);
}
