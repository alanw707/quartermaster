import { describe, expect, test } from "bun:test";
import { reduceLiveEvent, type LiveEffect, type LiveState } from "../ui/state/live-events.ts";

/**
 * The live session's event rules (ui/state/live-events.ts), without a page:
 * what each event leaves in the state and the effects it asks for.
 */
const cli = (out: string) => ({ out, err: "" });

function initial(over: Partial<LiveState> = {}): LiveState {
  return {
    id: "s1",
    facts: { provider: "anthropic", model: "claude-a", status: "running" },
    modelChoice: undefined,
    busy: false,
    refreshing: false,
    stopping: false,
    run: undefined,
    queue: [],
    gate: undefined,
    dialogs: [],
    activeChecks: undefined,
    backgroundJobs: [],
    workers: new Map(),
    outputs: new Map(),
    progress: undefined,
    turnStartedAt: undefined,
    lastTurnMs: undefined,
    ended: undefined,
    continuedIn: undefined,
    sent: 0,
    reports: 0,
    ...over,
  };
}

/** Events in order from `state`, the time moving on a second each; the state and every effect. */
function run(state: LiveState, ...events: unknown[]): { state: LiveState; effects: LiveEffect[] } {
  const effects: LiveEffect[] = [];
  let now = 1_000;
  for (const event of events) {
    const step = reduceLiveEvent(state, event as any, (now += 1000));
    state = step.state;
    effects.push(...step.effects);
  }
  return { state, effects };
}

const lines = (effects: LiveEffect[]) => effects.flatMap(e => e.type === "add" && e.entry.kind === "line" ? [[e.entry.cls, e.entry.text]] : []);
const items = (effects: LiveEffect[]) => effects.flatMap(e => e.type === "add" && e.entry.kind === "exchange" ? [e.entry.item] : []);

describe("turns", () => {
  test("a turn is busy from its start to its end, timed, its usage kept for the Working Line", () => {
    const context = { tokens: 10, limit: 100 };
    const start = initial({ progress: { turn: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, context, streamed: 5 } });
    const started = run(start, { type: "turn_started" });
    expect(started.state.busy).toBe(true);
    expect(started.state.turnStartedAt).toBe(2_000);
    expect(started.state.progress).toEqual({ turn: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, context, streamed: 0 });
    const tokens = { input: 3, output: 4, cacheRead: 0, cacheWrite: 0 };
    const ended = run(started.state,
      { type: "turn_usage", cli: cli("qm: turn 1: 3 input"), usage: { tokens, context, requests: 1 } },
      { type: "turn_ended", returned: [{ id: "q1", kind: "followUp", text: "later" }] });
    expect(ended.state.busy).toBe(false);
    expect(ended.state.stopping).toBe(false);
    expect(ended.state.lastTurnMs).toBe(1_000);
    expect(ended.state.turnStartedAt).toBeUndefined();
    expect(ended.state.progress).toEqual({ turn: tokens, context, streamed: 0 });
    expect(ended.effects).toEqual([
      { type: "add", entry: { kind: "line", cls: "meta usage", text: "qm: turn 1: 3 input", usage: { tokens, cost: "unknown" } } },
      { type: "give_back", items: [{ id: "q1", kind: "followUp", text: "later" }] as any },
    ]);
  });

  test("a turn ending while a goal runs or a Handoff is drafted leaves the session busy", () => {
    expect(run(initial({ busy: true, run: { status: "running" } as any }), { type: "turn_ended" }).state.busy).toBe(true);
    expect(run(initial({ busy: true, refreshing: true }), { type: "turn_ended" }).state.busy).toBe(true);
  });

  test("an interrupted turn hands its queue back and says so", () => {
    const { effects } = run(initial(), { type: "interrupted", cli: cli(""), queue: [{ id: "a", kind: "steer", text: "x" }] });
    expect(effects).toEqual([
      { type: "give_back", items: [{ id: "a", kind: "steer", text: "x" }] as any },
      { type: "add", entry: { kind: "line", cls: "warning", text: "qm: the turn was interrupted." } },
    ]);
  });
});

describe("tool calls", () => {
  test("a call's card is added, its output kept while it runs and dropped with its result", () => {
    const { state, effects } = run(initial(),
      { type: "tool_call", toolCallId: "t1", name: "shell", arguments: { command: "ls" } },
      { type: "tool_output", toolCallId: "t1", text: "a\n" },
      { type: "tool_output", toolCallId: "t1", text: "a\nb\n" });
    expect(state.outputs.get("t1")).toBe("a\nb\n");
    expect(effects[0]).toEqual({ type: "add", entry: { kind: "tool", toolCallId: "t1", name: "shell", arguments: { command: "ls" }, skillName: undefined, previous: undefined } });
    const done = run(state, { type: "tool_result", toolCallId: "t1", name: "shell", isError: false, cli: cli("") });
    expect(done.state.outputs.size).toBe(0);
    expect(items(done.effects)).toMatchObject([{ kind: "tool_result", toolCallId: "t1", name: "shell" }]);
    expect(done.state.reports).toBe(0);
    expect(run(state, { type: "tool_result", toolCallId: "t2", name: "delegate", cli: cli("") }).state.reports).toBe(1);
  });

  test("a quiet permission decision adds nothing; an answer is told in the command line's words or the page's", () => {
    expect(run(initial(), { type: "permission_decided", toolCallId: "t", how: "read_only", cli: cli("") }).effects).toEqual([]);
    expect(lines(run(initial(), { type: "permission_decided", toolCallId: "t", name: "shell", decision: "allowed", by: "you", how: "prompt", cli: cli("") }).effects))
      .toEqual([["meta", "shell: allowed (by you)"]]);
  });
});

describe("messages and budgets", () => {
  test("a follow-up delivered moves the view; a steer and an extension's message do not; worker reports are counted", () => {
    const { state, effects } = run(initial(),
      { type: "message_delivered", text: "next", delivery: "followUp" },
      { type: "message_delivered", text: "steer", delivery: "steer" },
      { type: "message_delivered", text: "ext", delivery: "nextTurn", by: "lint" },
      { type: "message_delivered", text: "", delivery: "followUp", by: "worker reports" });
    expect(state.sent).toBe(1);
    expect(state.reports).toBe(1);
    expect(items(effects).map(item => item.label ?? item.text)).toEqual(["next", "steer", "lint (extension, next turn)"]);
    expect(lines(effects)).toEqual([["meta", "Worker reports received"]]);
  });

  test("this session's own budget reached is told only when it blocks, or for a worker", () => {
    const reached = { type: "budget_reached", session: "s1", blocked: false, cli: cli("qm: budget reached") };
    expect(run(initial(), reached).effects).toEqual([]);
    expect(lines(run(initial(), { ...reached, blocked: true }).effects)).toEqual([["meta budget", "qm: budget reached"]]);
    expect(lines(run(initial({ facts: { brief: { chief: "c" } } }), reached).effects)).toEqual([["meta budget", "qm: budget reached"]]);
    expect(lines(run(initial(), { ...reached, session: "other" }).effects)).toEqual([["meta budget", "qm: budget reached"]]);
  });
});

describe("dialogs, gates and the session's end", () => {
  test("a dialog asked again replaces the first; answered, it goes and is recorded", () => {
    const asked = { type: "dialog_asked", cli: cli(""), dialogId: "d1", kind: "confirm", by: "ext", title: "Sure?" };
    const once = run(initial(), asked, { ...asked, title: "Really?" });
    expect(once.state.dialogs).toEqual([{ dialogId: "d1", kind: "confirm", by: "ext", title: "Really?" }] as any);
    const answered = run(once.state, { type: "dialog_answered", cli: cli(""), dialogId: "d1", kind: "confirm", by: "ext", answer: true });
    expect(answered.state.dialogs).toEqual([]);
    expect(items(answered.effects)).toEqual([{ kind: "dialog", dialog: "confirm", by: "ext", answer: true }]);
  });

  test("a stage waiting at its gate asks; a later move of the same workflow passes it", () => {
    const pending = run(initial(), { type: "workflow_stage", cli: cli("qm: Build: review waiting."), name: "Build", stage: "review", index: 1, status: "waiting", approval: "pending" });
    expect(pending.state.gate).toEqual({ name: "Build", stage: "review", index: 1 });
    expect(items(pending.effects)).toEqual([{ kind: "workflow", text: "Build: review waiting", name: "Build", stage: "review", status: "waiting", gate: "pending" }]);
    expect(run(pending.state, { type: "workflow_stage", cli: cli(""), name: "Build", stage: "review", index: 1, status: "claimed" }).state.gate).toBeDefined();
    expect(run(pending.state, { type: "workflow_stage", cli: cli(""), name: "Build", stage: "ship", index: 2, status: "running" }).state.gate).toBeUndefined();
  });

  test("the session's end clears what waits and says how it ended", () => {
    const waiting = initial({ stopping: true, refreshing: true, dialogs: [{ dialogId: "d" } as any], gate: { name: "w" } as any, activeChecks: {} as any });
    const { state, effects } = run(waiting, { type: "session_ended", reason: "user_exit", cli: cli("") });
    expect(state).toMatchObject({ stopping: false, refreshing: false, dialogs: [], gate: undefined, activeChecks: undefined, ended: "user_exit" });
    expect(lines(effects)).toEqual([["meta ended", "Session ended by user"]]);
  });
});

describe("models, workers, Handoffs and the opening snapshot", () => {
  test("a model switch keeps the session's roles and pin, and follows the reason's role", () => {
    const kept = initial({ modelChoice: { provider: "a", model: "m", wire: "w", thinking: "off", contextLimit: null, thinkingLevels: [], contextWindows: [], roles: [{ role: "goal", provider: "a", model: "m" }], pin: "p", auto: null } });
    const { state, effects } = run(kept, { type: "model_changed", cli: cli("qm: switched to b/n."), provider: "b", model: "n", wire: "w2", thinking: "high", thinkingLevels: ["high"], contextWindows: [], reason: { kind: "role", role: "goal" } });
    expect(state.facts).toMatchObject({ provider: "b", model: "n", status: "running" });
    expect(state.modelChoice).toEqual({ provider: "b", model: "n", wire: "w2", thinking: "high", contextLimit: null, thinkingLevels: ["high"], contextWindows: [], role: "goal", roles: [{ role: "goal", provider: "a", model: "m" }], auto: null, pin: "p" });
    expect(items(effects)[0]).toMatchObject({ kind: "model_changed", text: "switched to b/n", provider: "b" });
  });

  test("workers start, report activity and end; the opening snapshot keeps the ended ones and lists the running", () => {
    const started = run(initial(), { type: "worker_started", workerId: "w1", toolCallId: "t", job: 1, provider: "a", model: "m", access: "read" },
      { type: "worker_started", workerId: "w2", toolCallId: "t", job: 2, provider: "a", model: "m", access: "write" },
      { type: "worker_ended", workerId: "w1", outcome: "reported" },
      { type: "worker_activity", workerId: "nobody", activity: {} });
    expect([...started.state.workers.values()].map(w => [w.workerId, w.state])).toEqual([["w1", "reported"], ["w2", "running"]]);
    const opened = run(started.state, {
      type: "stream_opened", exchange: [], replying: "",
      session: { busy: true, workers: [{ workerId: "w3", toolCallId: "t", job: 3, provider: "a", model: "m", access: "read", cancelling: true }], queue: [{ id: "q", kind: "steer", text: "x" }] },
    });
    expect([...opened.state.workers.values()].map(w => [w.workerId, w.state])).toEqual([["w1", "reported"], ["w3", "cancelling"]]);
    expect(opened.state).toMatchObject({ busy: true, queue: [{ id: "q" }], dialogs: [], refreshing: false });
  });

  test("a drafting that failed waits for a choice; a Handoff ready replaces it; one started is followed", () => {
    expect(run(initial(), { type: "stream_opened", exchange: [], replying: "", session: { busy: false, pendingHandoff: { state: "failed", reason: "r" } } }).effects)
      .toEqual([{ type: "offer_choices", failure: { state: "failed", reason: "r" } as any }]);
    const handoff = { drafted: "rules" };
    expect(run(initial(), { type: "handoff_ready", handoff }).effects).toEqual([
      { type: "remove_choices" },
      { type: "add", entry: { kind: "line", cls: "meta", text: "Handoff built by fixed rules from the record." } },
      { type: "handoff_ready", handoff: handoff as any },
    ]);
    const started = run(initial(), { type: "handoff_started", startedSessionId: "s2" });
    expect(started.state.continuedIn).toEqual({ id: "s2", auto: true });
    expect(started.effects).toEqual([{ type: "advance", id: "s2" }]);
  });
});

test("the state given is never changed, and what an event leaves alone is the same object", () => {
  const state = initial({ outputs: new Map([["t", "x"]]) });
  const frozen = Object.freeze({ ...state });
  const { state: next } = run(frozen, { type: "tool_output", toolCallId: "u", text: "y" });
  expect(state.outputs.size).toBe(1);
  expect(next.outputs.size).toBe(2);
  expect(next.workers).toBe(state.workers);
  expect(next.dialogs).toBe(state.dialogs);
});
