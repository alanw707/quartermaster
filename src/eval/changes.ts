import type { RunFile } from "./run.ts";

/**
 * The changes milestone 7B's report judges (ticket 06): each is off by default, switched on in a live run by its
 * `--set` lines and, where replay can estimate it, in `qm replay` by its flags. A change is found in a run by its
 * `settings.overrides`: a run whose overrides are exactly a change's `set` is that change's live run, and a run
 * with none is a baseline. Add a row here for a new change; a row marked `pending` is one whose setting is not
 * built on this branch, shown in the report but never run or estimated.
 */

/**
 * What replay is given to estimate a change: summarisers added after `slice` (`--on`), masking (`--mask`, `--keep`),
 * and `contextCap`: the share of the recorded context limit masking is measured against, as a live session with
 * that setting measures it (`qm replay` has no flag for it: it measures against the whole limit).
 */
export type ChangeReplay = {
  on?: string[];
  mask?: { contextShare: number; keep: number };
  contextCap?: number;
  /**
   * The history summary (`qm replay --summarise <share> [--keep n]`): not on this branch, where an estimate given
   * it refuses. The place to wire the replay's own option when the strategy lands.
   */
  summarise?: { contextShare: number; keep?: number };
};

export type Change = {
  /** A short name, as the report and `--change` give it. */
  id: string;
  title: string;
  /** The settings that switch it on, by dotted key: a live run's `--set` lines. */
  set: Record<string, unknown>;
  /** How replay estimates it; absent when it cannot (`noReplay` says why). */
  replay?: ChangeReplay;
  /** The `qm replay` flags that estimate it, in words; or why there is no estimate. */
  replayFlags?: string;
  noReplay?: string;
  /**
   * What "no evidence lost" is for it. `summary`: every failing test and compiler error the recorded result showed
   * is still in what replay shows instead (and replay verifies). `reference`: what it leaves out stays one call
   * away, by a reference to the stored output (replay verifies). `none`: it takes nothing out of a result.
   */
  evidence: "summary" | "reference" | "none";
  /** Not on this branch: why, and where it comes from. Never run or estimated. */
  pending?: string;
  /** Why the evaluation runner cannot measure it at all: listed, never run, estimated or decided. */
  notMeasurable?: string;
};

/**
 * Masking at settings low enough for these short tasks. A batch must save 5% of the limit (`MIN_BATCH_SHARE`),
 * about 9,000 tokens of a 200,000-token model's capped limit: more than these tasks' old outputs come to. So the
 * limit is capped at a tenth (`contextCap`: 20,000 tokens), masking judged past 30% of that, the newest 4 results
 * kept (the default is 10), and the Handoff turned off (`handoff.contextShare`: null), since at half the capped
 * limit it would come first. The baseline's Handoff, at half of 180,000 tokens, is never reached on these tasks.
 */
export const TASK_MASKING = { contextShare: 0.3, keep: 4, contextCap: 0.1 } as const;

export const CHANGES: readonly Change[] = [
  {
    id: "summarisers",
    title: "Summarisers (bun-test, tsc, collapse)",
    set: { summarisers: ["bun-test", "tsc", "collapse"] },
    replay: { on: ["bun-test", "tsc", "collapse"] },
    replayFlags: "--on bun-test --on tsc --on collapse",
    evidence: "summary",
  },
  {
    id: "masking",
    title: "Masking old tool outputs (ADR-0020)",
    set: {
      "masking.on": true,
      "masking.contextShare": TASK_MASKING.contextShare,
      "masking.keep": TASK_MASKING.keep,
      contextCap: TASK_MASKING.contextCap,
      "handoff.contextShare": null,
    },
    replay: { mask: { contextShare: TASK_MASKING.contextShare, keep: TASK_MASKING.keep }, contextCap: TASK_MASKING.contextCap },
    replayFlags: `--mask ${TASK_MASKING.contextShare} --keep ${TASK_MASKING.keep}`,
    evidence: "reference",
  },
  {
    id: "result-search",
    title: "The result_search tool",
    set: { "tools.result_search": true },
    noReplay: "it changes what the model can do, not what a recorded request holds: live runs only",
    evidence: "none",
  },
  {
    id: "interface-short",
    title: "Tool interface: short",
    set: { "tools.interface": "short" },
    noReplay: "it changes the tool definitions every request carries (5,030 characters against the default's 5,681): live runs only",
    evidence: "none",
    pending: "the tool-interface arms (ticket 05, `tools.interface`: default, short or file) are on another branch, merged after this one",
  },
  {
    id: "interface-file",
    title: "Tool interface: file",
    set: { "tools.interface": "file" },
    noReplay: "it changes the tool definitions every request carries (5,476 characters against the default's 5,681): live runs only",
    evidence: "none",
    pending: "the tool-interface arms (ticket 05, `tools.interface`: default, short or file) are on another branch, merged after this one",
  },
  {
    id: "history-summary",
    title: "History summary (compaction)",
    set: { "history.summarise": true },
    replayFlags: "--summarise <share> [--keep n]",
    evidence: "reference",
    pending:
      "the history-summary strategy (ticket 05: `history.summarise`, with `history.contextShare` and `history.keep`; `qm replay --summarise`, " +
      "which refuses `--mask`) is on another branch, merged after this one; its estimate goes in as `summarise` in the replay this row is given",
  },
  {
    id: "history-full",
    title: "Full history (no Handoff): the compaction comparison's other arm",
    set: { "handoff.contextShare": null },
    noReplay: "it takes nothing away; the history summary is judged against it",
    evidence: "none",
    pending: "an arm of the history-summary comparison (ticket 05), run beside it when that lands",
  },
  {
    id: "handoffs",
    title: "Handoffs (compaction by a new session)",
    set: {},
    evidence: "none",
    notMeasurable:
      "a Handoff is judged between turns and the runner does not follow a Session Chain, so in a one-prompt evaluation it cannot differ from full history",
  },
];

/** A change's `--set` arguments, as `qm eval run` takes them: `--set 'summarisers=["bun-test"]'`. */
export function setArgs(change: Pick<Change, "set">): string[] {
  return Object.entries(change.set).flatMap(([key, value]) => ["--set", `${key}=${typeof value === "string" ? value : JSON.stringify(value)}`]);
}

/** The same, quoted for a shell: each value in single quotes when it holds anything a shell would read. */
export function setWords(change: Pick<Change, "set">): string {
  const args = setArgs(change);
  return args.map((arg) => (/^[\w.:=/-]+$/.test(arg) ? arg : `'${arg}'`)).join(" ");
}

/** Two values as JSON says them, keys in any order. */
function sameValue(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => sameValue(x, b[i]));
  if (a && b && typeof a === "object" && typeof b === "object") {
    const ka = Object.keys(a).sort();
    const kb = Object.keys(b).sort();
    return sameValue(ka, kb) && ka.every((k) => sameValue((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
  }
  return a === b;
}

/** The change a run is the live run of, by its overrides; "baseline" for a run with none; undefined for overrides no change has. */
export function changeOfRun(run: Pick<RunFile, "settings">, changes: readonly Change[] = CHANGES): Change | "baseline" | undefined {
  const overrides = run.settings.overrides ?? {};
  if (Object.keys(overrides).length === 0) return "baseline";
  return changes.find((change) => sameValue(change.set, overrides));
}
