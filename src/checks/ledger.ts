import { createHash } from "node:crypto";
import type { SessionEvent, SessionRecord } from "../record.ts";
import { lastKnownHead } from "./events.ts";
import { verdict, type Verdict, type VerdictOptions } from "./verdict.ts";
import { verdictView, type VerdictView } from "./view.ts";

/**
 * A running session's checks ledger: the events of its record that the verdict
 * and its view read, kept as they are appended, so neither has to read the whole
 * record again (tens of megabytes in a long session) at every check, claim or
 * verdict request. Seeded from the record's events when a session is continued,
 * then fed by `SessionRecord.watch`. Cold callers (an ended session, `qm verify`)
 * still judge the record they read.
 *
 * What is kept is exactly what `verdict`, `verdictView` and `fileStateOf` look
 * at, in record order; everything else is left out. A `tool_call` keeps only the
 * fields they read. Where an event is left out right after a `turn_usage`, a gap
 * marker stands in for it, since a `model_changed` immediately after a
 * `turn_usage` means something different from one later (`logicalTurns`).
 */

const KEPT = new Set(["session_start", "session_resumed", "workspace", "head_moved", "file_changed", "restored", "check_run",
  "turn_usage", "model_changed", "workflow_stage"]);

/** Changes the verdict: a listener is told of each. */
const JUDGED = new Set(["file_changed", "restored", "check_run", "head_moved", "workspace", "session_resumed"]);

const GAP = "ledger_gap";

/** The event as the ledger keeps it, or undefined when nothing the verdict reads is in it. */
function kept(event: SessionEvent): SessionEvent | undefined {
  if (KEPT.has(event.type)) return event;
  if (event.type === "tool_call") {
    const { seq, time, type, toolCallId, name, inner } = event;
    return { seq, time, type, toolCallId, name, ...(inner !== undefined ? { inner } : {}) };
  }
  if (event.type === "browser_action" && (event.screenshot || event.console || event.refused)) return event;
  return undefined;
}

export class CheckLedger {
  private readonly kept: SessionEvent[] = [];
  /** Each path's content after its last change, as `fileStateOf` folds them. */
  private readonly after = new Map<string, string | null>();
  private fileStates: { head: string | null; state: string } | undefined;
  private readonly listeners = new Set<(event: SessionEvent) => void>();

  constructor(earlier: readonly SessionEvent[] = []) {
    for (const event of earlier) this.add(event);
  }

  /** Follow `record`: each event appended from now on is added. Returns the function that stops. */
  follow(record: Pick<SessionRecord, "watch">): () => void {
    return record.watch((event) => this.add(event));
  }

  /** Hear each event that may change the verdict, once it is added. Returns the function that stops listening. */
  watch(listener: (event: SessionEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  add(event: SessionEvent): void {
    const keep = kept(event);
    if (!keep) {
      // A dropped event right after a `turn_usage` keeps the two apart.
      if (this.kept.at(-1)?.type === "turn_usage") this.kept.push({ seq: event.seq, time: event.time, type: GAP });
      return;
    }
    this.kept.push(keep);
    this.fold(keep);
    if (JUDGED.has(keep.type)) for (const listener of this.listeners) listener(keep);
  }

  private fold(event: SessionEvent): void {
    if (event.type === "restored" && Array.isArray(event.files)) {
      for (const file of event.files) {
        if (file?.result === "applied" && typeof file.path === "string" && (typeof file.after === "string" || file.after === null)) {
          this.after.set(file.path, file.after);
          this.fileStates = undefined;
        }
      }
    }
    if (event.type !== "file_changed" || typeof event.path !== "string") return;
    this.after.set(event.path, typeof event.after === "string" ? event.after : null);
    this.fileStates = undefined;
  }

  /** The events kept, in record order. */
  get events(): readonly SessionEvent[] {
    return this.kept;
  }

  /** `fileStateOf` the record's events, without going through them. */
  fileState(head: string | null): string {
    if (this.fileStates?.head === head) return this.fileStates.state;
    const lines = [`HEAD ${head ?? "none"}`, ...[...this.after.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([path, sha]) => `${path}\0${sha ?? "deleted"}`)];
    const state = createHash("sha256").update(lines.join("\n"), "utf8").digest("hex");
    this.fileStates = { head, state };
    return state;
  }

  /** `verdict` on the record's events. */
  verdict(options: VerdictOptions = {}): Verdict {
    const head = options.head !== undefined ? options.head : lastKnownHead(this.kept);
    return verdict(this.kept, { ...options, head, fileState: this.fileState(head) });
  }

  /** `verdictView` on the record's events, with `now` the verdict as the running session judges it. */
  view(options: VerdictOptions = {}, now?: Verdict): VerdictView {
    return verdictView(this.kept, options, now);
  }
}
