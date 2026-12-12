/**
 * The widths of the drawer's small bars (critique inspector#3, usage#5): pure, so a test can
 * hold them without a page.
 */

/**
 * A bar's fill, in percent of its track: `n` of `scale`, never past the track, and never
 * thinner than `least` percent when there is anything at all, so a small figure still shows.
 */
export function fillPercent(n: number, scale: number, least = 0): number {
  if (!(scale > 0) || !(n > 0)) return 0;
  return Math.min(100, Math.max(least, (100 * n) / scale));
}

/**
 * The segments of a stacked bar worth drawing: each kind's width in percent of `scale`,
 * leaving out those under `least` percent, which would draw as a sliver between their
 * neighbours' separators and read as a bracket.
 */
export function shownSegments<K extends string>(kinds: readonly K[], tokens: Record<K, number>, scale: number, least: number): { key: K; width: number }[] {
  if (!(scale > 0)) return [];
  return kinds.map((key) => ({ key, width: (100 * (tokens[key] ?? 0)) / scale })).filter((segment) => segment.width >= least && segment.width > 0);
}
