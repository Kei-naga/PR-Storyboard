export type SanitizeMermaidResult = { ok: true; diagram: string } | { ok: false; reason: string };

const HTML_ESCAPES: ReadonlyMap<string, string> = new Map([
  ["&", "&amp;"],
  ["<", "&lt;"],
  [">", "&gt;"],
  ['"', "&quot;"],
  ["'", "&#39;"],
]);

const ALLOWED_MERMAID_HEADER =
  /^(?:flowchart|graph|sequenceDiagram|stateDiagram-v2|stateDiagram|classDiagram|erDiagram)(?:\s|$)/;

const FORBIDDEN_MERMAID_PATTERNS: ReadonlyArray<{ pattern: RegExp; reason: string }> = [
  { pattern: /%%\{/, reason: "Mermaid directive overrides (%%{...}%%) are disallowed." },
  { pattern: /(?:^|[\n;])\s*click\b/i, reason: "Mermaid click directives are disallowed." },
  {
    // Keep javascript:/vbscript: broad while scoping data: to RFC 2397 data-URI syntax
    // so prose labels or class fields like `+data: string` are not falsely rejected.
    pattern: /\b(?:javascript|vbscript)\s*:|\bdata\s*:\s*(?:[a-z0-9.+-]+\/[a-z0-9.+-]+|[;,])/i,
    reason: "Dangerous URL schemes are disallowed.",
  },
  {
    pattern: /<\s*(?:script|iframe|svg)\b|\bon[a-z]+\s*=/i,
    reason: "Raw HTML script or event attributes are disallowed.",
  },
];

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (ch) => HTML_ESCAPES.get(ch) as string);
}

export function sanitizeMermaid(source: string): SanitizeMermaidResult {
  const normalized = source.replace(/\r\n?/g, "\n").trim();
  const contentLines = normalized
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("%%"));

  const header = contentLines[0];
  if (header === undefined || !ALLOWED_MERMAID_HEADER.test(header)) {
    return {
      ok: false,
      reason: "Mermaid diagram must start with a supported safe diagram type.",
    };
  }
  if (contentLines.length < 2) {
    return { ok: false, reason: "Mermaid diagram must include at least one body line." };
  }
  for (const rule of FORBIDDEN_MERMAID_PATTERNS) {
    if (rule.pattern.test(normalized)) {
      return { ok: false, reason: rule.reason };
    }
  }
  return { ok: true, diagram: normalized };
}
