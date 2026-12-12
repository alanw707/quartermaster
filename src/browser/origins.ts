/**
 * Approved origins (milestone fourteen, ticket 02; ADR-0028): where the session's browser may go.
 * Pure. A pattern is `scheme://host[:port]`: the host exact or `*.example.com` (any subdomain), the
 * port a number, `*` for any, or left out for the scheme's default. `http://localhost:*` approves
 * every local port. Nothing else (no paths, no wildcard schemes).
 */

/** What a session may open when the config names no origins but has a visual check. */
export const DEFAULT_ORIGINS: readonly string[] = ["http://localhost:*", "http://127.0.0.1:*"];

type Pattern = { scheme: string; host: string; port: string };

const PATTERN = /^(https?):\/\/(\*\.)?([a-z0-9.-]+|\[[0-9a-f:]+\])(?::(\*|\d{1,5}))?\/?$/i;

function parsePattern(text: string): Pattern | undefined {
  const match = PATTERN.exec(text.trim());
  if (!match || (match[4] && match[4] !== "*" && Number(match[4]) > 65535)) return undefined;
  const scheme = match[1]!.toLowerCase();
  return { scheme, host: `${match[2] ?? ""}${match[3]!.toLowerCase()}`, port: match[4] ?? (scheme === "https" ? "443" : "80") };
}

/** What is wrong with a config's `browser.origins`, as the end of `has a "browser.origins" that ...`; undefined when right. */
export function originListProblem(value: unknown): string | undefined {
  const example = 'such as ["http://localhost:*"], or null for none';
  if (!Array.isArray(value)) return `is not a list of origins, ${example}`;
  const wrong = value.find((entry) => typeof entry !== "string" || !parsePattern(entry));
  if (wrong !== undefined) return `has ${JSON.stringify(wrong)}, which is not an origin (scheme://host, with :port or :*), ${example}`;
  return undefined;
}

/** Whether `url` may be opened under `patterns`. `about:blank` always may; anything not http(s) never. */
export function originAllowed(url: string, patterns: readonly string[]): boolean {
  if (url === "about:blank") return true;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.username || parsed.password) return false;
  const scheme = parsed.protocol.replace(/:$/, "");
  if (scheme !== "http" && scheme !== "https") return false;
  const host = parsed.hostname.toLowerCase();
  const port = parsed.port || (scheme === "https" ? "443" : "80");
  return patterns.some((text) => {
    const pattern = parsePattern(text);
    if (!pattern || pattern.scheme !== scheme) return false;
    if (pattern.port !== "*" && pattern.port !== port) return false;
    if (pattern.host.startsWith("*.")) return host.endsWith(pattern.host.slice(1)) && host.length > pattern.host.length - 1;
    return host === pattern.host;
  });
}

/** The origin of a URL, for messages: `http://localhost:3000`; the URL itself when it has none. */
export function originOf(url: string): string {
  try {
    const origin = new URL(url).origin;
    return origin === "null" ? url : origin;
  } catch {
    return url;
  }
}
