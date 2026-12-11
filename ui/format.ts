/** How the page writes figures the core sends. */

/** A whole number with separators, as the command line prints it. */
export const count = (n: number) => n.toLocaleString("en-US");

/** A share (0 to 1) as a percentage with one decimal. */
export const percent = (share: number) => `${(share * 100).toFixed(1)}%`;

/** `2026-12-08T14:30:52.123Z` as `2026-12-08 14:30` (UTC), as `qm sessions` prints it. */
export const when = (iso: string | undefined) => (iso ? iso.replace("T", " ").slice(0, 16) : "?");

/** An error's message, for a problem line or the page's alert. */
export const messageOf = (error: unknown) => String((error as Error)?.message ?? error);

/**
 * The call a card or prompt shows: for a `use_tool` call (ticket 02), the
 * tool it calls (`inner`) and that tool's arguments; for any other, the call as made.
 */
export function shownCall(call: { name: string; inner?: string; arguments?: unknown }): { name: string; args: unknown } {
  if (!call.inner) return { name: call.name, args: call.arguments };
  return { name: call.inner, args: (call.arguments as { arguments?: unknown } | undefined)?.arguments };
}

/**
 * A command that sends its output to a file (`> out.log`, `*> $log`, `| Out-File`),
 * so nothing shows while it runs. Not `2>`: only the errors go elsewhere.
 */
const REDIRECTED = /(?:^|[^=\-\d])(?:\*|1)?>>?\s*[^\s>&|]|\|\s*(?:Out-File|Set-Content|Add-Content)\b/i;
export const redirectsOutput = (command: string) => REDIRECTED.test(command);
