/** Browser-compatible: model text cannot initiate arbitrary network requests via media tags. */
export function agentMediaUrl(raw: string, origin?: string): string {
  if (!raw || /[\u0000-\u0020\\]/.test(raw) || raw.startsWith("//")) return "";
  try {
    const current = new URL(origin || (typeof window !== "undefined" ? window.location.origin : "http://agent.invalid")).origin;
    const url = new URL(raw, current);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.hash) return "";
    const decoded = decodeURIComponent(url.pathname);
    if (/[\\\u0000]/.test(decoded) || decoded.split("/").includes("..")) return "";
    if (url.origin === current && /^\/(?:media|api\/media|uploads)\/[\w%./-]+$/.test(url.pathname) && !url.search) return raw;
    const publicBase = process.env.NEXT_PUBLIC_IMAGE_BASE_URL;
    if (publicBase) { const base = new URL(publicBase); if (url.origin === base.origin && url.pathname.startsWith(base.pathname.replace(/\/$/, "") + "/") && !url.search) return raw; }
  } catch { /* Invalid URLs remain plain text. */ }
  return "";
}

/** Extract the destination URL from an inline Markdown image `(...)` body:
 * accepts bare URL, optional surrounding spaces, `<url>`, and optional quoted
 * title (`"..."` or `'...'`). Rejects unquoted trailing tokens. Linear time. */
export function extractMarkdownImageDestination(body: string): string {
  const trimmed = body.trim();
  if (!trimmed) return "";
  let dest = "";
  let rest = "";
  if (trimmed.startsWith("<")) {
    const close = trimmed.indexOf(">", 1);
    if (close <= 1) return "";
    dest = trimmed.slice(1, close);
    rest = trimmed.slice(close + 1);
  } else {
    let split = 0;
    while (split < trimmed.length && !/[\t\r\n ]/.test(trimmed[split])) split++;
    dest = trimmed.slice(0, split);
    rest = trimmed.slice(split);
  }
  if (!dest) return "";
  if (rest) {
    if (!/^[\t\r\n ]/.test(rest)) return "";
    const title = rest.trim();
    if (!title) return dest;
    const quote = title[0];
    if ((quote !== '"' && quote !== "'") || title.length < 2 || title[title.length - 1] !== quote) return "";
    for (let i = 1; i < title.length - 1; i++) {
      if (title[i] === "\\") { if (i + 1 >= title.length - 1) return ""; i++; continue; }
      if (title[i] === quote) return "";
    }
  }
  return dest;
}
