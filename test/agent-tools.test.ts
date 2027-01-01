import { expect, test } from "bun:test";
import { agentToolPolicy, recordedAgentTools, toolDiscovery } from "../src/agents/tool-policy.ts";

test("unknown tool notices wait for every late source and ignore unavailable built-ins", () => {
  const names = ["web_search", "browser", "diagnostics", "registered", "remote", "typo"];
  const tools = toolDiscovery(names, [{ name: "registered" }], 2);
  expect(tools.notice()).toBeUndefined();
  tools.listed(1, [{ name: "remote" }]);
  tools.listed(1, []);
  expect(tools.notice()).toBeUndefined();
  tools.listed(0, []);
  expect(tools.notice()).toBe("Unknown agent tools: typo.");
  expect(toolDiscovery(["all", "-read"], [], 0).notice()).toBeUndefined();
});

test("late tools obey the recorded ceiling even when the profile changes", () => {
  const saved = recordedAgentTools({ tools: ["remote", "shell"] });
  const policy = agentToolPolicy(saved, true);
  expect(["remote", "new", "job", "write", "web_search"].filter(policy.permits)).toEqual(["remote", "job"]);
});
