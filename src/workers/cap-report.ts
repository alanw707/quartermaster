/**
 * The most of the workers' reports a run keeps, in its `desktop_run` snapshots and on the stream.
 * The next round's prompt reads 24,000 characters of them; each worker's own record keeps its whole report.
 */
export const REPORT_CHARS = 64_000;
const JOB_HEADING = /^## Job \d+ of \d+ \([^\n]+\)\s*$/gm;

/** A workers' report cut to `REPORT_CHARS`, each job's part cut alike so every job keeps its heading and its start. */
export function capReport(report: string | undefined): string | undefined {
  if (report === undefined || report.length <= REPORT_CHARS) return report;
  const headings = [...report.matchAll(JOB_HEADING)].map((match) => match.index!);
  const starts = headings.length && headings[0] === 0 ? headings : [0, ...headings];
  const parts = starts.map((start, i) => report.slice(start, starts[i + 1] ?? report.length));
  const share = Math.floor(REPORT_CHARS / parts.length);
  const cut = "\n…(cut; the worker's record has the whole report)\n";
  return parts.map((part) => (part.length <= share ? part : part.slice(0, Math.max(0, share - cut.length)) + cut)).join("");
}
