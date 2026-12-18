/**
 * How the sidebar and the sessions list put a session in words: why it
 * ended, and the short name of its folder. Pure, so the tests can call them.
 */

/** Why a session ended, in plain words, from its record's end reason (`EndReason`), and whether its Handoff is still to be started. */
export function endWords(reason: string | undefined, handoffNotStarted?: boolean): string {
  if (reason === "handoff") return handoffNotStarted ? "Handoff drafted, not started" : "handed off";
  const words = reason === "app_closed" ? "ended when the app closed" : reason === "interrupt" || reason === "interrupted_twice" ? "ended by interrupt" : reason === "reported" ? "reported" : "ended";
  return handoffNotStarted ? `${words}, Handoff not started` : words;
}

/** The reason in the session itself. A draft alone does not prove a successor started. */
export function endStatus(reason: string): string {
  if (reason === "user_exit") return "ended by user";
  if (reason === "handoff") return "ended with a Handoff";
  if (reason === "cancelled") return "cancelled";
  if (reason === "reported") return "ended after reporting";
  return endWords(reason);
}

const segments = (path: string) => path.split(/[\\/]/).filter(Boolean);

/**
 * Each folder's short name for its group's heading: its last segment, or as
 * many of its last segments as it takes to tell it from another folder with
 * the same last ones (`work\api` and `home\api`). Keyed by the folder as given.
 */
export function folderLabels(folders: readonly string[]): Map<string, string> {
  const parts = folders.map(segments);
  const tail = (p: string[], n: number) => p.slice(-n).join("\\").toLowerCase();
  const labels = new Map<string, string>();
  folders.forEach((folder, i) => {
    const mine = parts[i]!;
    let depth = 1;
    while (depth < mine.length && parts.some((other, j) => j !== i && other.length > 0 && tail(other, depth) === tail(mine, depth))) depth++;
    labels.set(folder, mine.length === 0 ? folder : mine.slice(-depth).join("\\"));
  });
  return labels;
}

/**
 * The costs of a list's rows with what they share said once: when every
 * priced cell is one amount in the same provider and unit (`$0.016455
 * (anthropic, USD)`), that `(anthropic, USD)` goes to the column's heading
 * and the cells keep the amounts. Cells with no price (`no turns`, `price
 * unknown (…)`) are kept as they are. Otherwise every cell is kept whole.
 */
export function sharedCostUnit(costTexts: readonly string[]): { unit?: string; cells: string[] } {
  const one = /^(\$?\d[\d.]*) \(([^()]+)\)$/;
  const priced = costTexts.map((text) => one.exec(text)).filter((m): m is RegExpExecArray => m !== null);
  const units = new Set(priced.map((m) => m[2]));
  const unpricedCell = (text: string) => !/\d/.test(text.split(" (")[0]!);
  if (priced.length === 0 || units.size !== 1 || costTexts.some((text) => !one.test(text) && !unpricedCell(text))) return { cells: [...costTexts] };
  return { unit: [...units][0], cells: costTexts.map((text) => one.exec(text)?.[1] ?? text) };
}

/** What `qm run` says when no Handoff was drafted, by reason. */
export const NO_HANDOFF: Record<string, string> = {
  failed: "the drafting request failed",
  interrupted: "the drafting turn was interrupted",
  no_text: "the reply had no text",
};
