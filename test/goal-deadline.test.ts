import { expect, spyOn, test } from "bun:test";
import type { Session } from "../src/runner.ts";
import { DesktopRun } from "../src/serve/studio.ts";
import { blankPlan, type Progress } from "../src/studio.ts";

test("a recovered goal rejects an audit that settles at its deadline before the timer fires", async () => {
  const plan = { ...blankPlan("goal"), request: "Finish", criteria: "Verified", rounds: 1, minutes: 1 };
  const previousRun: Progress = {
    id: "goal", plan, status: "running", stage: 0, attempt: 1, review: true, used: 2, elapsed: 59000, note: "Reviewing",
  };
  const states: string[] = [];
  const session = {
    previousRun, checks: [], record: { watch() {}, append() {} },
    async desktopTurn() {
      expect(session.desktopPermit?.()).toBe(true);
      now += 1000;
      return true;
    },
    lastReply: () => JSON.stringify({ verdict: "met", evidence: ["Confirmed"] }),
  } as unknown as Session;
  const run = new DesktopRun(session, { update: r => states.push(r.status), workersEnded() {}, switched() {} });
  expect(run.state?.status).toBe("paused");
  let now = Date.now();
  const clock = spyOn(Date, "now").mockImplementation(() => now);
  try {
    await run.control("resume");
    expect(states).not.toContain("complete");
    expect(run.state).toMatchObject({ plan, status: "blocked", limitReached: true, elapsed: 60000, used: 3, attempt: 1 });
    expect(() => run.control("resume")).toThrow("Run limit reached");
  } finally {
    clock.mockRestore();
  }
});
