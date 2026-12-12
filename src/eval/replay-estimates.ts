import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { FileOutputStore, sha256Of, type OutputStore } from "../context/output-store.ts";
import { textOf } from "../context/preview.ts";
import { replay, shownWith, type Replay } from "../context/replay.ts";
import { withSummarisers } from "../context/summarisers.ts";
import { readRecord, type SessionEvent } from "../record.ts";
import { DEFAULT_TOOL_OUTPUT_CAP } from "../tools/cap.ts";
import { CHANGES, type Change, type ChangeReplay } from "./changes.ts";
import type { RunFile, Trial } from "./run.ts";

/**
 * Replay estimates for the report (milestone 7B, ticket 06): each replay-able change run over the recorded
 * sessions of a run, as `qm replay <session> <the change's flags>` would, with the replay module's own functions.
 * Per trial: the tokens sent and the tokens it would have sent, whether the record verifies, and the evidence the
 * change would have lost. Nothing runs and no provider is asked.
 */

/** One evidence item a recorded result showed that the replayed one does not: which call, and what. */
export type LostEvidence = { toolCallId: string; item: string };

export type TrialEstimate = {
  task: string;
  trial: number;
  sessionId: string;
  /** Estimated tokens sent in all, as recorded and as replayed (a quarter of the characters). */
  recordedTokens: number;
  tokens: number;
  /** Every request rebuilds byte for byte and the recorded rules reproduce every stored result: `qm replay`'s "Verified". */
  verified: boolean;
  /** Why not verified, in words. */
  problems: string[];
  results: Replay["results"];
  /** Masking's batches, when the change masks; `limit` null when the record has no context limit. */
  masking?: { batches: number; limit: number | null };
  /** The history summaries replay made (ADR-0028), as masking's batches. */
  summaries?: { batches: number; limit: number | null };
  /** Failing tests and compiler errors the recorded results showed that the replayed ones do not. */
  lost: LostEvidence[];
};

export type ChangeEstimate = {
  change: string;
  flags: string;
  trials: TrialEstimate[];
  /** Trials with no record to replay, and why. */
  skipped: { task: string; trial: number; reason: string }[];
  total: { recordedTokens: number; tokens: number };
  /** True when every trial replayed verifies (and there was one). */
  verified: boolean;
  lost: number;
};

/** A test's name in `(fail) name [1.23ms]`, bun's line for a failing test. */
const FAIL = /^\(fail\) (.+?)(?: \[[\d.]+m?s\])?\s*$/;
/** A compiler error's code and message, as tsc prints it to a pipe or with --pretty. */
const TS_ERROR = /(?:\(\d+,\d+\):|:\d+:\d+ -) error (TS\d+): (.*)$/;

/**
 * The evidence in a result's text: each failing test's name, and each compiler error's code with the start of its
 * message. Pure.
 */
export function evidenceIn(text: string): string[] {
  const items = new Set<string>();
  for (const line of text.split(/\r?\n/)) {
    const fail = FAIL.exec(line);
    if (fail) items.add(`failing test "${fail[1]}"`);
    const ts = TS_ERROR.exec(line);
    if (ts) items.add(`${ts[1]}: ${ts[2]!.slice(0, 60)}`);
  }
  return [...items];
}

/** Whether `item` is still shown in `text`: a test by its name, an error by its code and message's start. Pure. */
function stillShown(item: string, text: string): boolean {
  const test = /^failing test "(.*)"$/.exec(item);
  if (test) return text.includes(test[1]!);
  const [code, message] = [item.slice(0, item.indexOf(":")), item.slice(item.indexOf(":") + 2)];
  return text.includes(code) && text.includes(message);
}

/**
 * The evidence the rules `rules` lose against what was recorded: for each tool result, every failing test and
 * compiler error its recorded text showed that the text the rules would show does not. Results with no stored
 * output are left out (replay leaves them as recorded).
 */
export function lostEvidence(events: readonly SessionEvent[], store: OutputStore, rules: readonly string[]): LostEvidence[] {
  const start = events.find((event) => event.type === "session_start");
  const cap = typeof start?.toolOutputCap === "number" ? start.toolOutputCap : DEFAULT_TOOL_OUTPUT_CAP;
  const argsOf = new Map<string, unknown>();
  for (const event of events) if (event.type === "tool_call") argsOf.set(String(event.toolCallId), event.arguments);
  const lost: LostEvidence[] = [];
  for (const event of events) {
    if (event.type !== "tool_result") continue;
    const message = event.message as { toolCallId?: string; content: Parameters<typeof textOf>[0] };
    const id = String(message.toolCallId);
    const recorded = textOf(message.content);
    const items = evidenceIn(recorded);
    if (items.length === 0) continue;
    const replayed = shownWith(event, argsOf.get(id), cap, store, rules);
    if (!replayed) continue;
    const text = textOf(replayed);
    for (const item of items) if (!stillShown(item, text)) lost.push({ toolCallId: id, item });
  }
  return lost;
}

/**
 * The events with the context limit masking is judged against capped at `cap` of the recorded one, as a live
 * session with `contextCap` measures it: the limit is put on `session_start` (a copy), where replay looks first.
 * Nothing a request is rebuilt from changes. As they are when no limit is recorded.
 */
export function withCappedLimit(events: readonly SessionEvent[], cap: number): readonly SessionEvent[] {
  const start = events.find((event) => event.type === "session_start");
  if (!start) return events;
  const startLimit = (start.contextLimit as { tokens?: unknown } | undefined)?.tokens;
  const measured = (events.find((event) => event.type === "turn_usage")?.context as { limit?: unknown } | undefined)?.limit;
  const limit = typeof startLimit === "number" ? startLimit : typeof measured === "number" ? measured : undefined;
  if (limit === undefined) return events;
  const capped = { ...start, contextLimit: { tokens: Math.floor(limit * cap), source: "contextCap" } } as SessionEvent;
  return events.map((event) => (event === start ? capped : event));
}

/** A recorded session's estimate under one change's replay. */
export function estimateSession(recordedEvents: readonly SessionEvent[], store: OutputStore, how: ChangeReplay): Omit<TrialEstimate, "task" | "trial"> {
  const events = how.contextCap !== undefined && (how.mask || how.summarise) ? withCappedLimit(recordedEvents, how.contextCap) : recordedEvents;
  const recorded = replay(events, store);
  const rules = withSummarisers(recorded.recordedRules, how.on ?? []);
  const result = replay(events, store, { preview: rules, ...(how.mask ? { masking: how.mask } : {}), ...(how.summarise ? { summarising: how.summarise } : {}) });
  const { requestFailures, notReproduced } = result.verification;
  const problems = [
    ...requestFailures.map((f) => `request ${f.index} does not verify: ${f.reason}`),
    ...(notReproduced.length > 0 ? [`the recorded rules do not reproduce ${notReproduced.length} tool result(s)`] : []),
  ];
  // A validation error may have no stored output. A reference that was actually
  // issued, however, must still retrieve the exact evidence it promised.
  const checked = new Set<string>();
  for (const event of events) {
    if (event.type !== "tool_result") continue;
    const digest = (event.message as { details?: { shown?: { sha256?: string } } })?.details?.shown?.sha256;
    if (!digest || checked.has(digest)) continue;
    checked.add(digest);
    const text = store.get(digest);
    if (text === undefined || sha256Of(text) !== digest) problems.push("stored output missing or damaged: " + digest);
  }
  return {
    sessionId: result.sessionId,
    recordedTokens: result.total.recordedTokens,
    tokens: result.total.tokens,
    verified: problems.length === 0,
    problems,
    results: result.results,
    ...(result.masking ? { masking: { batches: result.masking.batches.length, limit: result.masking.limit } } : {}),
    ...(result.summaries ? { summaries: { batches: result.summaries.batches.length, limit: result.summaries.limit } } : {}),
    lost: how.on && how.on.length > 0 ? lostEvidence(events, store, rules) : [],
  };
}

/** A trial's session's events and its outputs: its record, and the outputs folder beside it. */
function trialRecord(trial: Trial): { events: SessionEvent[]; store: OutputStore } | string {
  if (!trial.record || !trial.sessionId) return "no session";
  if (!existsSync(trial.record)) return `its record is gone (${trial.record})`;
  const events = readRecord(trial.record, (notice) => { throw new Error(notice); });
  return { events, store: new FileOutputStore(join(dirname(trial.record), `${trial.sessionId}.outputs`)) };
}

/** One change's estimate over the run's trials. */
export function estimateChange(run: Pick<RunFile, "trials">, change: Change): ChangeEstimate {
  if (!change.replay || change.pending) throw new Error(`${change.id} cannot be estimated by replay`);
  const trials: TrialEstimate[] = [];
  const skipped: ChangeEstimate["skipped"] = [];
  for (const trial of run.trials) {
    try {
      const found = trialRecord(trial);
      if (typeof found === "string") throw new Error(found);
      trials.push({ task: trial.task, trial: trial.trial, ...estimateSession(found.events, found.store, change.replay) });
    } catch (error) {
      skipped.push({ task: trial.task, trial: trial.trial, reason: (error as Error).message });
    }
  }
  return {
    change: change.id,
    flags: change.replayFlags ?? "",
    trials,
    skipped,
    total: { recordedTokens: trials.reduce((s, t) => s + t.recordedTokens, 0), tokens: trials.reduce((s, t) => s + t.tokens, 0) },
    verified: skipped.length === 0 && trials.length > 0 && trials.every((t) => t.verified),
    lost: trials.reduce((s, t) => s + t.lost.length, 0),
  };
}

/** Every replay-able change that is not pending, over the run's recorded sessions. */
export function estimateChanges(run: Pick<RunFile, "trials">, changes: readonly Change[] = CHANGES): ChangeEstimate[] {
  return changes.filter((change) => change.replay && !change.pending).map((change) => estimateChange(run, change));
}
