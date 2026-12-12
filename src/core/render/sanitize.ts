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
