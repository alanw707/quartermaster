/** How the page writes figures the core sends. */

/** A whole number with separators, as the command line prints it. */
export const count = (n: number) => n.toLocaleString("en-US");

/** A share (0 to 1) as a percentage with one decimal. */
export const percent = (share: number) => `${(share * 100).toFixed(1)}%`;

/** `2026-12-08T14:30:52.123Z` as `2026-12-08 14:30` (UTC), as `qm sessions` prints it. */
export const when = (iso: string | undefined) => (iso ? iso.replace("T", " ").slice(0, 16) : "?");

/** An error's message, for a problem line or the page's alert. */
export const messageOf = (error: unknown) => String((error as Error)?.message ?? error);
