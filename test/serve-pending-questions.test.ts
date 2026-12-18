import { afterEach, beforeEach, expect, test } from "bun:test";
import { connect } from "../src/gateway.ts";
import { LiveSessions, NoBudgetQuestion, startOptions, type LiveSession } from "../src/serve/live-sessions.ts";
import type { RunnerEvent } from "../src/events.ts";
import type { ReadAnswer } from "../src/session-phase.ts";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { sandbox, type Sandbox } from "./harness.ts";

/**
 * #11: each question a live session waits on is an object with an id, and the runner's read of an answer names
 * the question it reads for, so a budget question and a permission prompt pending together each get their own
 * answer, whatever order their reads come in. Driven through the runner's own hooks of a real live session.
 */

const KEY = "sk-ant-test-0000-not-a-real-key";

let fake: FakeProvider;
let box: Sandbox;
let sessions: LiveSessions | undefined;
const saved = { home: process.env.QM_HOME, url: process.env.QM_ANTHROPIC_BASE_URL };

beforeEach(async () => {
  fake = startFakeProvider();
  box = sandbox();
  await box.run(["login", "anthropic"], KEY + "\n");
  process.env.QM_HOME = box.home;
  process.env.QM_ANTHROPIC_BASE_URL = fake.url;
});

afterEach(async () => {
  await sessions?.endAll("app_closed");
  sessions = undefined;
  for (const [name, value] of [["QM_HOME", saved.home], ["QM_ANTHROPIC_BASE_URL", saved.url]] as const) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  await fake.stop();
  box.cleanup();
});

/** A live session, and the hooks its runner was given: what it emits and how it reads an answer. */
async function open(): Promise<{ live: LiveSession; emit: (event: RunnerEvent) => void; read: ReadAnswer }> {
  sessions = new LiveSessions();
  const live = sessions.start(await startOptions(await connect("anthropic", "claude-sonnet-4-5"), box.work, "ask"));
  const options = (live as unknown as { session: { options: { onEvent: (event: RunnerEvent) => void; readAnswer: ReadAnswer } } }).session.options;
  return { live, emit: options.onEvent, read: options.readAnswer };
}

const budgetAsked = (questionId: string): RunnerEvent => ({
  type: "budget_asked", questionId, text: "The session's budget of 2 requests is reached.", suggested: 2,
  scope: "session", session: "s", unit: "requests", notional: false, limit: 2, spent: 2,
} as unknown as RunnerEvent);
const permissionAsked = (toolCallId: string): RunnerEvent => ({ type: "permission_asked", toolCallId, name: "shell", arguments: { command: "ls" }, description: "ls" });

test("a budget question and a permission prompt pending together each get their own answer, whichever is read first", async () => {
  const { live, emit, read } = await open();
  emit(budgetAsked("budget-1"));
  emit(permissionAsked("toolu_1"));
  expect(live.pendingQuestions).toEqual([
    { id: "toolu_1", kind: "permission", toolCallId: "toolu_1" },
    { id: "budget-1", kind: "budget", questionId: "budget-1" },
  ]);
  // The prompt's read comes first, while the budget question waits unread: by timing it would have taken the budget's answer.
  const permission = read(undefined, "toolu_1");
  const budget = read(undefined, "budget-1");
  live.answerBudget({ raise: 5 });
  live.answer("toolu_1", "deny");
  expect(await permission).toBe("n");
  expect(await budget).toBe("5");
});

test("each answer names the question it answers: one naming another question is refused, one naming none takes the one waiting", async () => {
  const { live, emit, read } = await open();
  emit(budgetAsked("budget-1"));
  const first = read(undefined, "budget-1");
  expect(() => live.answerBudget("stop", "budget-0")).toThrow(NoBudgetQuestion);
  live.answerBudget("stop", "budget-1");
  expect(await first).toBe("stop");
  emit({ type: "budget_decided", scope: "session", session: "s", unit: "requests", notional: false, decision: "stop", limit: 2 } as unknown as RunnerEvent);
  expect(live.pendingQuestions).toEqual([]);
  expect(() => live.answerBudget("stop")).toThrow(NoBudgetQuestion);

  // A read for a question never told answers nothing; an older read naming no question still finds the one waiting.
  expect(await read(undefined, "toolu_unknown")).toBeUndefined();
  emit(permissionAsked("toolu_2"));
  const legacy = read();
  live.answer("toolu_2", "allow");
  expect(await legacy).toBe("y");
});
