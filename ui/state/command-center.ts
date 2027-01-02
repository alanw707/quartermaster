import type { ListEntry } from "./list-entry.ts";

export const states = {
  waiting: ["?", "Needs you"], stuck: ["!", "Stuck"], stopped: ["Ⅱ", "Stopped"],
  working: ["◌", "Working"], done: ["✓", "Done"], idle: ["○", "Ready"],
} as const;
export type JobState = keyof typeof states;
// Only exact, standalone questions. A filename, extra clause or instruction
// must still reach the model. No transcript content goes into this matcher.
export function statusQuestion(text: string) {
  const q = text.trim().toLowerCase().replace(/[?!.]+$/, "").replace(/’/g, "'").replace(/[ \t]+/g, " ");
  if (/^(?:what(?:'s| is) running|which (?:jobs|agents) are running|(?:show|list) (?:(?:running|active) )?(?:jobs|workers|tasks))(?: (?:right )?now)?$/.test(q)) return "working";
  if (/^(?:what(?:'s| is) waiting(?: (?:on|for) me)?|what needs my (?:attention|approval)|show pending approvals)$/.test(q)) return "waiting";
  if (/^(?:how many tokens (?:have i used|did i use|have we used|did we use)|how much (?:have i spent|did i spend|have we spent|did we spend)|(?:show )?(?:tokens|token usage|spending)) today$/.test(q)) return "usage";
}

export type Overview = {
  costs?: import("../../src/cost.ts").Cost[];
  unpriced?: number;
  transitions?: Record<string, { time: number; event: string }[]>;
  tokens: number; partial: boolean; actions: Record<string, string>; stopped: string[] };

/** A handoff collapses the old lead into the new one. The original
 * owner still records reviews and may be waiting for worker permission. */
export type CenterEntry = ListEntry & {
  decisionOwner?: string;
  otherDecisions?: ListEntry[];
  conversationId?: string;
};

export function workerOwner(entry: ListEntry, records: ReadonlyMap<string, ListEntry>) {
  const chief = (records.get(entry.id) ?? entry).brief?.chief;
  return chief ? records.get(chief) : undefined;
}

export function needsReview(entry: ListEntry, records: ReadonlyMap<string, ListEntry>) {
  return !!(entry.brief && entry.status !== "running" && entry.changedFiles &&
    !workerOwner(entry, records)?.reviewedWorkers?.includes(entry.id));
}
export function centerEntries(visible: ListEntry[], records: ListEntry[]): CenterEntry[] {
  const byId = new Map(records.map(e => [e.id, e]));
  return visible.map(entry => {
    if (!entry.autoFrom || entry.brief) return entry;
    const reviewed = new Set(entry.reviewedWorkers);
    const seen = new Set([entry.id]);
    let live = entry.live;
    let decisionOwner: string | undefined;
    const otherDecisions: ListEntry[] = [];
    let previous = entry.autoFrom;
    while (previous && !seen.has(previous)) {
      seen.add(previous);
      const earlier = byId.get(previous);
      if (!earlier || earlier.cwd !== entry.cwd || earlier.brief) break;
      if (earlier.live?.status === "waiting" && live?.status !== "waiting") {
        live = earlier.live;
        decisionOwner = earlier.id;
      } else if (earlier.live?.status === "waiting") otherDecisions.push(earlier);
      for (const id of earlier.reviewedWorkers ?? []) reviewed.add(id);
      previous = earlier.autoFrom ?? "";
    }
    return { ...entry, live, decisionOwner, otherDecisions, reviewedWorkers: [...reviewed] };
  });
}

export function commandCenter(entries: CenterEntry[], since: number, activity: Overview, thinking = false, typing = false) {
  const byId = new Map(entries.map(e => [e.id, e]));
  const stopped = new Set(activity.stopped);
  // A lead stays busy while it owns workers. Keep its connection in the globe,
  // but never present its first user message as another running assignment.
  const coordinating = new Set(entries.flatMap(row => row.brief && row.status === "running" && row.live?.busy && !stopped.has(row.id) ? [row.brief.chief] : []));
  const models = new Map<string, number>();
  const jobs: { entry: CenterEntry; state: JobState; title: string; step: string; updated: number; project?: string }[] = [];
  const feed: { time: number; title: string; event: string; entry: ListEntry }[] = [];
  for (const entry of entries.flatMap(row => [row, ...(row.otherDecisions ?? []).map(owner =>
    ({ ...owner, conversationId: row.id, decisionOwner: owner.id }))])) {
    const chief = workerOwner(entry, byId);
    const pending = needsReview(entry, byId);
    const elsewhere = entry.external && !stopped.has(entry.id);
    const orphan = entry.status === "running" && !entry.live && !elsewhere;
    const active = !stopped.has(entry.id) && (elsewhere || entry.status === "running" && (entry.live?.busy || entry.live?.background));
    const interrupted = orphan || stopped.has(entry.id) || entry.status === "interrupted" ||
      ["interrupt", "interrupted_twice", "cancelled", "app_closed"].includes(entry.endReason ?? "");
    const history = activity.transitions?.[entry.id] ?? [];
    const state: JobState = entry.live?.status === "waiting" ? "waiting"
      : active ? "working" : interrupted ? "stopped" : entry.failed ? "stuck"
      : pending ? "waiting" : entry.status === "ended" || entry.turns || history.length ? "done" : "idle";
    const title = entry.lead && state === "working" ? (entry.live?.background ? "Background commands" : "Quartermaster") : entry.title || entry.route?.name || (entry.brief ? "Worker " + entry.brief.job : "Conversation");
    const started = Date.parse(entry.started ?? "") || 0;
    const updated = Math.max(started, history.at(-1)?.time ?? 0, ...[entry.endedAt, entry.workedAt, entry.askedAt].map(t => Date.parse(t ?? "") || 0));
    if (updated < since && !pending && state !== "working" && state !== "waiting") continue;
    const waiting = entry.live?.waitingFor?.kind;
    const step = state === "waiting" ? waiting ? { permission: "Permission requested", budget: "Budget reached",
      dialog: "Answer requested", gate: "Approval requested" }[waiting] : pending ? "Review changes" : "Answer requested"
      : elsewhere ? "Running in another process" : state === "working" ? activity.actions[entry.id] || (entry.lead ? entry.live?.background ? "Running in the background" : "Responding" : entry.latest || "In progress")
      : state === "stuck" ? "Check the last result" : state === "stopped" ? "Work interrupted"
      : entry.latest || (entry.turns ? entry.turns + (entry.turns === 1 ? " turn" : " turns") : "No messages");
    jobs.push({ entry, state, title, step: pending && state !== "waiting" ? step + " · Review changes" : step, updated, project: chief?.cwd ?? entry.cwd });
    if (state === "working" && entry.model) models.set(entry.model, (models.get(entry.model) ?? 0) + 1);
    if (started >= since) feed.push({ time: started, title, event: "Started", entry });
    for (const row of history) {
      if (row.time >= since && (row !== history.at(-1) || state === "working" || state === "waiting"))
        feed.push({ ...row, entry, title });
    }
    if (updated >= since && state !== "idle" && state !== "working")
      feed.push({ time: updated, title, event: states[state][1], entry });
  }
  const order: JobState[] = ["waiting", "working", "stuck", "stopped", "done", "idle"];
  jobs.sort((a,b) => order.indexOf(a.state) - order.indexOf(b.state) || b.updated - a.updated);
  const count = (state: JobState) => jobs.filter(job => job.state === state).length;
  const waiting = count("waiting"), stuck = count("stuck"), working = count("working");
  const core = thinking ? "thinking" : typing ? "listening" : waiting ? "waiting" : stuck ? "stuck"
    : working ? "working" : count("done") ? "done" : "idle";
  const active = jobs.filter(j => j.state === "working");
  const sessions = active.filter(j => !j.entry.brief);
  const agents = active.filter(j => j.entry.brief);
  const sentence = [thinking ? "Thinking" : typing ? "Listening" : working ? "Working" : "",
    waiting ? waiting + (waiting === 1 ? " needs you" : " need you") : "",
    stuck ? stuck + " stuck" : ""]
    .filter(Boolean).join(" · ") || "Ready when you are";
  const work = jobs.filter(({entry, state}) => !entry.lead || state !== "working" || entry.live?.background || !coordinating.has(entry.id));
  return { jobs: work, models, core, sentence, sessions: sessions.length, agents: agents.length,
    orbit: [...sessions, ...agents].map(j => j.entry.id), feed: feed.sort((a,b) => b.time - a.time).slice(0, 30) };
}
