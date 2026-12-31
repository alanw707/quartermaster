import { expect, test } from "bun:test";
import { findTemplate, planIn, planOf, planRequest } from "../src/plan-draft.ts";
import { validate } from "../src/plan-run.ts";
import { templates } from "../src/studio.ts";

/** Plans made by talking (ADR-0037): what the model is asked, and its reply read back as a plan that can start. */

const reply = (plan: unknown, before = "Here is the plan.", after = "") => `${before}\n\n\`\`\`qm-plan\n${JSON.stringify(plan)}\n\`\`\`\n${after}`;

test("each kind of run, as the model writes it, becomes a plan the engine accepts", () => {
  const goal = planIn(reply({ kind: "goal", name: "Green tests", goal: "Make the tests pass", criteria: ["bun test exits 0", "No test is skipped"] }))!;
  expect(goal.before).toBe("Here is the plan.");
  expect(validate(goal.plan!)).toMatchObject({ kind: "goal", request: "Make the tests pass", criteria: "bun test exits 0\nNo test is skipped" });
  const workflow = planOf({ kind: "workflow", name: "Export", goal: "Add CSV export", steps: [
    { name: "Plan", instructions: "Look first.", approval: true }, { name: "Build", instructions: "Build it.", checks: "all", workers: [{ brief: "Write tests", access: "write", files: ["test/**"] }] },
  ], limits: { requests: 60 } });
  expect(validate(workflow)).toMatchObject({ requests: 60, minutes: 30, steps: [{ gate: true, checks: [] }, { gate: false, checks: "all", jobs: [{ access: "write", files: ["test/**"] }] }] });
  // A worker reads unless its brief says it writes.
  expect(validate(planOf({ kind: "workers", goal: "Review", workers: [{ brief: "Review src" }] })).steps[0]!.jobs).toEqual([{ brief: "Review src", access: "read" }]);
});

test("workflow drafts keep optional agent, inherited access and file scope across saves", () => {
  const worker = { brief: "Implement", agent: "developer", files: ["src/**"] };
  const draft = { kind: "workflow", goal: "Build", steps: [{ name: "Code", instructions: "Build it", workers: [worker] }] };
  const saved = validate(planOf(draft), true);
  expect(saved.steps[0]!.jobs).toEqual([worker]);
  const prompt = planRequest({ kind: "workflow" }, "Build", saved, [], "developer (Implement changes)");
  expect(prompt).toContain("developer (Implement changes)");
  expect(prompt).toContain('"agent":"developer"');
  expect(planRequest({ kind: "workers" }, "Build", undefined, [])).not.toContain("agent");
  expect(() => planOf({ kind: "workers", goal: "Build", workers: [{ ...worker, access: "typo" }] })).toThrow("read or write");
  expect(() => planOf({ kind: "workers", goal: "Build", workers: [{ ...worker, agent: 42 }] })).toThrow("agent");
});

test("a plan that cannot run says what is missing, and one still being written is not shown as broken", () => {
  expect(planIn(reply({ kind: "goal", goal: "Faster" }))!.problem).toBe("The goal has no result that can be checked.");
  expect(planIn(reply({ kind: "workflow", goal: "x", steps: [] }))!.problem).toBe("The workflow has no steps.");
  expect(planIn(reply({ kind: "workers", goal: "x", workers: Array(5).fill({ brief: "y" }) }))!.problem).toBe("Delegation takes one to four workers.");
  expect(planIn("Sure.\n```qm-plan\n{ kind: goal }\n```")!.problem).toBe("The plan is not in the expected form.");
  expect(planIn("Sure.\n```qm-plan\n{\"kind\": \"go")).toEqual({ before: "Sure.", after: "", open: true });
  expect(planIn("Use ```qm-plan inline, or\n```json\n{}\n```")).toBeUndefined();
});

test("the request holds the developer's words, the workflow to start from and the project's checks", () => {
  const feature = findTemplate("feature", [], [])!;
  expect(feature).toBe(templates[0]!);
  const text = planRequest({ kind: "workflow", name: "Feature" }, "Add CSV export", feature, ["test", "types"]);
  expect(text).toStartWith("Add CSV export\n\n");
  expect(text).toContain("The project's checks: test, types.");
  for (const each of feature.steps) expect(text).toContain(each.instructions);
  // Nothing typed is a request too: the model asks.
  expect(planRequest({ kind: "goal" }, " ", undefined, [])).toStartWith("Help me set a goal.\n\n");
  // The developer's own copy of a workflow comes before the built-in one.
  expect(findTemplate("FEATURE", [{ ...feature, description: "Mine" }], [])!.description).toBe("Mine");
});
