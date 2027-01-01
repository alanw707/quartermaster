import type { ListEntry } from "./list-entry.ts";

export const states = {
  waiting: ["?", "Needs you"], stuck: ["!", "Stuck"], stopped: ["Ⅱ", "Stopped"],
  working: ["◌", "Working"], done: ["✓", "Done"], idle: ["○", "Ready"],
} as const;
export type JobState = keyof typeof states;
export type Overview = {
  transitions?: Record<string, { time: number; event: string }[]>;
  tokens: number; partial: boolean; actions: Record<string, string>; stopped: string[] };

export function commandCenter(entries: ListEntry[], since: number, activity: Overview, thinking = false, typing = false) {
  const byId = new Map(entries.map(e => [e.id, e]));
  const stopped = new Set(activity.stopped);
  const models = new Map<string, number>();
  const jobs: { entry: ListEntry; state: JobState; title: string; step: string; updated: number; project?: string }[] = [];
  const feed: { time: number; title: string; event: string; entry: ListEntry }[] = [];
  for (const entry of entries) {
    const chief = entry.brief && byId.get(entry.brief.chief);
    const pending = !!(entry.brief && entry.changedFiles && !chief?.reviewedWorkers?.includes(entry.id));
    const elsewhere = entry.external && !stopped.has(entry.id);
    const active = elsewhere || entry.status === "running" && (!entry.live || entry.live.busy || entry.live.background);
    const interrupted = stopped.has(entry.id) || entry.status === "interrupted" ||
      ["interrupt", "interrupted_twice", "cancelled", "app_closed"].includes(entry.endReason ?? "");
    const history = activity.transitions?.[entry.id] ?? [];
    const state: JobState = entry.live?.status === "waiting" ? "waiting"
      : active ? "working" : interrupted ? "stopped" : entry.failed ? "stuck"
      : pending ? "waiting" : entry.status === "ended" || entry.turns || history.length ? "done" : "idle";
    const title = entry.title || entry.route?.name || (entry.brief ? "Worker " + entry.brief.job : "Conversation");
    const started = Date.parse(entry.started ?? "") || 0;
    const updated = Math.max(started, history.at(-1)?.time ?? 0, ...[entry.endedAt, entry.workedAt, entry.askedAt].map(t => Date.parse(t ?? "") || 0));
    if (updated < since && !pending && state !== "working" && state !== "waiting") continue;
    const waiting = entry.live?.waitingFor?.kind;
    const step = state === "waiting" ? waiting ? { permission: "Permission requested", budget: "Budget reached",
      dialog: "Answer requested", gate: "Approval requested" }[waiting] : pending ? "Review changes" : "Answer requested"
      : elsewhere ? "Running in another process" : state === "working" ? activity.actions[entry.id] || entry.latest || "In progress"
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
  const order = Object.keys(states);
  jobs.sort((a,b) => order.indexOf(a.state) - order.indexOf(b.state) || b.updated - a.updated);
  const count = (state: JobState) => jobs.filter(job => job.state === state).length;
  const waiting = count("waiting"), stuck = count("stuck"), working = count("working");
  const core = thinking ? "thinking" : typing ? "listening" : waiting ? "waiting" : stuck ? "stuck"
    : working ? "working" : count("done") ? "done" : "idle";
  const sentence = [thinking ? "Thinking" : typing ? "Listening" : "",
    waiting ? waiting + (waiting === 1 ? " needs you" : " need you") : "",
    stuck ? stuck + " stuck" : "", working ? working + " working" : "",
    count("stopped") ? count("stopped") + " stopped" : "", count("done") ? count("done") + " done" : ""]
    .filter(Boolean).join(" · ") || "Ready when you are";
  return { jobs, models, core, sentence, feed: feed.sort((a,b) => b.time - a.time).slice(0, 30) };
}
