/**
 * Newest first, in the core's own order (`recordPaths`, src/sessions.ts): by the start second the id begins with,
 * then, for sessions started in the same second, by `started` (the `session_start` time, to the millisecond),
 * then by id.
 */
export function newestFirst(a: { id: string; started?: string }, b: { id: string; started?: string }): number {
  const [x, y] = [a.id.slice(0, 15), b.id.slice(0, 15)];
  if (x !== y) return x < y ? 1 : -1;
  const [p, q] = [a.started ?? "", b.started ?? ""];
  if (p !== q) return p < q ? 1 : -1;
  return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
}
