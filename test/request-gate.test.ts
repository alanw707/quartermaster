/** Request admission (request-gate.ts) without a budget: the gates in force decide every attempt, in order. */
import { expect, test } from "bun:test";
import { RequestAdmission } from "../src/request-gate.ts";

function admission(cancelled = false) {
  const emitted: string[] = [];
  const a = new RequestAdmission({
    record: { sessionId: "s1", append: () => ({ seq: 0 }), watch: () => {} } as never,
    emit: (event) => emitted.push(event.type),
    meter: { provisional: () => undefined } as never,
    connection: () => ({}) as never,
    turnSignal: () => undefined,
    workerCancelled: () => cancelled,
  });
  return { a, emitted };
}

test("every gate must permit an attempt; the first refusal stops it and later gates are not asked", async () => {
  const { a } = admission();
  const asked: string[] = [];
  const offFirst = a.addGate({ permit: () => (asked.push("first"), true) });
  const offSecond = a.addGate({ permit: () => (asked.push("second"), false) });
  a.addGate({ permit: () => (asked.push("third"), true) });
  expect(await a.beforeAttempt()).toBe(false);
  expect(asked).toEqual(["first", "second"]);
  offSecond();
  offFirst();
  expect(await a.beforeAttempt()).toBe(true);
  expect(await a.admitRequest(new AbortController().signal)).toBe(true);
});

test("gates are told every event and each response's tokens; a cancelled worker sends nothing", async () => {
  const { a } = admission(true);
  const told: unknown[] = [];
  a.addGate({ activity: (event) => told.push(event.type), charge: (tokens) => told.push(tokens) });
  a.activity({ type: "turn_started", turn: 1 } as never);
  a.charge(42);
  expect(told).toEqual(["turn_started", 42]);
  expect(await a.beforeAttempt()).toBe(false);
});
