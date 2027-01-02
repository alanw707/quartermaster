import { jobIntent, matchesJob } from "../ui/state/job-intent.ts";
import { expect, test } from "bun:test";
import { needsReview, workerOwner, centerEntries, commandCenter, statusQuestion } from "../ui/state/command-center.ts";
import type { ListEntry } from "../ui/state/list-entry.ts";

test("local lookups match only complete Command center questions", () => {
  expect(statusQuestion("What's running right now?")).toBe("working");
  expect(statusQuestion("What’s waiting on me?")).toBe("waiting");
  expect(statusQuestion("  How many tokens have we used today?  ")).toBe("usage");
  expect(statusQuestion("How much did I spend today?")).toBe("usage");
  for (const text of ["What's running on port 443?", "What is running? Stop it.", "How many tokens did I use yesterday?", "show active jobs\nand stop them", "what is waiting in src/index.ts?", "What's running in this repo?"])
    expect(statusQuestion(text)).toBeUndefined();
});

const empty = { tokens: 0, partial: false, actions: {}, stopped: [] };
const base: ListEntry = { id: "a", started: "2026-12-31T10:00:00Z", status: "ended", turns: 1, statusText: "", costText: "", title: "Check" };
const active: ListEntry = { ...base, status: "running", model: "fast", live: { status: "running", busy: true } };
const ask: ListEntry = { ...active, id: "b", live: { status: "waiting", busy: true, waitingFor: { kind: "budget" } } };
const failed = { ...base, id: "c", failed: true as const };
const worker = { ...base, id: "worker", brief: { chief: "a", toolCallId: "call", job: 1 }, changedFiles: 1 };

test("a transferred worker still counts its permission once and stops asking after review", () => {
  const owner = { ...ask, cwd: "/work", reviewedWorkers: ["worker"] };
  const next = { ...active, cwd: "/work", autoFrom: owner.id };
  const visible = centerEntries([next, worker], [owner, next, worker]);
  const summary = commandCenter(visible, 0, empty);
  expect(summary.jobs.filter(j => j.state === "waiting").map(j => j.entry.id)).toEqual([next.id]);
  expect(summary.jobs[0]?.step).toBe("Budget reached");
  expect(next.live?.status).toBe("running");
  expect(centerEntries([next], [{ ...owner, cwd: "/other" }, next])[0]?.live?.status).toBe("running");
});

test("opening a waiting conversation targets the same decision across repeated handoffs", () => {
  const first = { ...ask, cwd: "/work" };
  const middle = { ...base, id: "middle", cwd: first.cwd, autoFrom: first.id };
  const latest = { ...active, cwd: first.cwd, autoFrom: middle.id };
  const owner = (...history: ListEntry[]) => centerEntries([latest], [latest, ...history])[0]?.decisionOwner;
  expect(owner(middle, first)).toBe(first.id);
  expect(owner(first, { ...middle, live: ask.live })).toBe(middle.id);
  expect(owner({ ...middle, autoFrom: latest.id }, first)).toBeUndefined();
  expect(owner({ ...middle, cwd: "/other" }, first)).toBeUndefined();
  expect(owner({ ...middle, brief: worker.brief }, first)).toBeUndefined();
});

test("two waiting owners remain independently actionable in one conversation", () => {
  const first = { ...ask, cwd: "/work", title: "Original", reviewedWorkers: [worker.id] };
  const middle = { ...ask, id: "middle", cwd: first.cwd, autoFrom: first.id };
  const latest = { ...active, cwd: first.cwd, autoFrom: middle.id };
  const saved = { ...worker, brief: { ...worker.brief, chief: first.id } };
  const records = [first, middle, latest, saved];
  const owners = new Map(records.map(row => [row.id, row]));
  const summary = commandCenter(centerEntries([latest, worker], records), 0, empty);
  expect(summary.sentence).toContain("2 need you");
  expect(summary.jobs.filter(j => j.state === "waiting").map(j => j.entry.decisionOwner).sort()).toEqual([first.id, middle.id]);
  expect(workerOwner(worker, owners)).toBe(first);
  expect(needsReview(worker, owners)).toBe(false);
});

test("activity survives a refresh without duplicating the last finished turn", () => {
  const transitions = { a: [{ time: 10, event: "Done" }, { time: 20, event: "Working" }, { time: 30, event: "Done" }] };
  const result = commandCenter([{ ...base, started: new Date(1).toISOString() }], 0, { ...empty, transitions });
  expect(result.feed.map(f => f.event)).toEqual(["Done", "Working", "Done", "Started"]);
});

test("core order always counts decisions", () => {
  const mix = [active, ask, failed];
  expect(commandCenter([], 0, empty).core).toBe("idle");
  expect(commandCenter([base], 0, empty).core).toBe("done");
  expect(commandCenter([active], 0, empty).core).toBe("working");
  expect(commandCenter([active, failed], 0, empty).core).toBe("stuck");
  expect(commandCenter(mix, 0, empty).core).toBe("waiting");
  expect(commandCenter(mix, 0, empty, false, true).core).toBe("listening");
  const state = commandCenter(mix, 0, empty, true, true);
  expect(state.core).toBe("thinking");
  expect(state.sentence).toContain("1 needs you");
  expect(state.models.get("fast")).toBe(1);
});
test("only active sessions and subagents orbit, independent of history and waiting decisions", () => {
  const running = {...worker, status: "running" as const, live: active.live};
  const view = commandCenter([failed, ask, active, running, {...base, id:"old", status:"interrupted"}], 0, empty);
  expect(view.orbit).toEqual(["a", "worker"]);
  expect([view.sessions, view.agents]).toEqual([1, 1]);
  expect(view.sentence).not.toContain("stopped");
  expect(commandCenter([base, worker], 0, empty).orbit).toEqual([]);
});

test("unaccepted changes stay visible across days and stopped workers never appear running", () => {
  expect(commandCenter([base, worker], Infinity, empty).jobs[0]?.state).toBe("waiting");
  expect(commandCenter([{ ...base, reviewedWorkers: ["worker"] }, worker], Infinity, empty).jobs).toEqual([]);
  expect(commandCenter([worker], 0, { ...empty, stopped: ["worker"] }).jobs[0]?.state).toBe("stopped");
  expect(commandCenter([{ ...base, status: "interrupted" }], 0, empty).jobs[0]?.state).toBe("stopped");
  const result = commandCenter([{ ...base, endedAt: "2026-12-31T11:00:00Z" }], 0, empty);
  expect(result.feed.map(f => f.event)).toEqual(["Done", "Started"]);
});

test("a coordinating lead does not duplicate work, but keeps approvals visible", () => {
  const lead = {...active, lead:true as const, title:"Old question"};
  const child = {...worker, status:"running" as const, live:active.live};
  expect(commandCenter([lead, child],0,empty).jobs.map(j=>j.title)).toEqual([child.title!]);
  expect(commandCenter([{...lead,live:ask.live},child],0,empty).jobs[0]?.state).toBe("waiting");
  expect(commandCenter([child],0,{...empty,stopped:[child.id]}).orbit).toEqual([]);
  expect(commandCenter([{...child,live:undefined}],0,empty).jobs[0]?.state).toBe("stopped");
});

test("job instructions open a local selection and ordinary messages stay in chat", () => {
  expect(jobIntent("Please stop the desktop control task.")).toEqual({kind:"stop", query:"desktop control"});
  expect(jobIntent("cancel job")).toEqual({kind:"stop", query:""});
  expect(jobIntent("Tell worker Build: Keep going")).toEqual({kind:"message",query:"Build",message:"Keep going"});
  expect(matchesJob("desktop control","Add Windows desktop control","repo")).toBe(true);
  expect(matchesJob("desktop control","Add Windows","repo")).toBe(false);
  expect(jobIntent("Why did the worker stop?")).toBeUndefined();
  expect(jobIntent("Stop using this file")).toBeUndefined();
  expect(jobIntent("stop job A\nthen commit")).toBeUndefined();
});
