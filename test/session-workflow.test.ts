/** A session's workflow (session-workflow.ts) without a session: commands refused while busy, and nothing to claim without a workflow. */
import { expect, test } from "bun:test";
import { SessionWorkflow, WorkflowError, type WorkflowContext } from "../src/session-workflow.ts";
import { WorkflowError as RunnerWorkflowError } from "../src/runner.ts";

function workflow(over: Partial<WorkflowContext> = {}) {
  const ctx = { ended: () => false, busy: () => false, ...over } as WorkflowContext;
  return new SessionWorkflow(ctx, undefined, undefined, (message) => new Error(`refused: ${message}`));
}

test("a new session without a carried workflow has none, and no stage or gate waits", () => {
  const flow = workflow();
  expect(flow.now).toBeUndefined();
  expect(flow.pendingGate).toBeUndefined();
  expect(flow.stageWaiting).toBe(false);
  expect(flow.takeNotices()).toEqual([]);
  expect(() => flow.claim("done")).toThrow("No workflow is running");
  expect(() => flow.stop()).toThrow(WorkflowError);
  expect(() => flow.runStage()).toThrow("no workflow stage waits to start");
});

test("its commands wait for a running turn or checks; the runner's WorkflowError is the same class", () => {
  const flow = workflow({ busy: () => true });
  expect(() => flow.stop()).toThrow("refused: a turn or checks are running");
  expect(() => flow.answerGate("spec", "approved", "cli" as never)).toThrow("refused: a turn or checks are running");
  expect(RunnerWorkflowError).toBe(WorkflowError);
});
