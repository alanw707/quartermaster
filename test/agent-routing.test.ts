import { expect, test } from "bun:test";
import { resolveAgents } from "../src/agents/profiles.ts";
import { routeProblem, workerRouter } from "../src/agents/routing.ts";
import { type LoadedSettings, DEFAULT_SETTINGS, projectSettingProblem, SETTING_KEYS } from "../src/settings.ts";
import type { ListedModel } from "../src/model-list.ts";

const chief = { provider: "codex", model: "main" } as const;
const explorer = resolveAgents([{ name: "explorer", layer: "builtin", source: "builtin", text: "---\ndescription: explore\nstrength: fast\n---\nExplore." }]).agents[0]!;
function config(): LoadedSettings {
  const sources = Object.fromEntries(SETTING_KEYS.map(k => [k, "default"])) as LoadedSettings["sources"];
  return { settings: structuredClone(DEFAULT_SETTINGS), files: { user: "test" }, sources, unknown: [], projectFiles: [], notices: [] };
}
function item(id: string, tokens?: number): ListedModel {
  return { id, name: id, contextLimit: tokens ? { tokens, source: "test" } : null, contextWindows: [], thinkingLevels: [] };
}

test("ranked choices require twice the estimated context and share one provider listing", async () => {
  const loaded = config();
  loaded.settings.agents.strengths.codex = { fast: ["blocked", "small", "exact", "unknown"] };
  loaded.settings.workers.allowedModels = ["codex/small", "codex/exact", "codex/unknown"];
  let calls = 0;
  const route = workerRouter(chief, loaded, [], async () => {
    calls++;
    return [item("unranked"), item("blocked"), item("small", 99), item("exact", 100), item("unknown")];
  });
  expect(await route(explorer, undefined, 50)).toMatchObject({ model: "exact", reason: "fast" });
  expect(await route(explorer, undefined, 51)).toMatchObject({ model: "unknown" });
  expect(await route(explorer, undefined, 50, "codex/exact")).toMatchObject({ model: "unknown" });
  expect(await route(explorer, undefined, 51, "codex/unknown")).toMatchObject({ model: "unknown" });
  expect(calls).toBe(1);
});

test("profile, explicit job, pin, alias, and plain worker follow precedence", async () => {
  const loaded = config();
  const models = loaded.settings.models;
  models.roles.explore = "codex/mapped";
  models.pin = "codex/pin";
  const route = workerRouter(chief, loaded, [], async () => ["profile", "job", "pin", "mapped"].map(id => item(id)));
  expect(await route({ ...explorer, model: "codex/profile" }, "codex/job", 1)).toMatchObject({ model: "profile" });
  expect(await route(explorer, "codex/job", 1)).toMatchObject({ model: "job" });
  expect(await route(explorer, undefined, 1)).toMatchObject({ model: "pin" });
  expect(await route(undefined, undefined, 1)).toMatchObject(chief);
  models.pin = null;
  expect(await route(explorer, undefined, 1)).toMatchObject({ model: "mapped" });
});

test("untrusted provider changes are rejected before listing, including role and fallback targets", async () => {
  const loaded = config();
  loaded.settings.models.roles.explore = "anthropic/remote";
  loaded.sources["models.roles"] = "project";
  let calls = 0;
  const list = async () => { calls++; return [item("remote")]; };
  expect(await workerRouter(chief, loaded, [], list)(explorer, undefined, 1)).toHaveProperty("problem");
  expect(calls).toBe(0);
  expect(routeProblem({ provider: "anthropic", model: "remote" }, ["codex"], null, false)).toContain("agents.providers");
  loaded.sources["models.roles"] = "user";
  expect(await workerRouter(chief, loaded, [], list)(explorer, undefined, 1)).toMatchObject({ model: "remote" });
  loaded.settings.workers.allowedModels = ["codex/main"];
  expect(projectSettingProblem(loaded.settings, "workers.allowedModels", null)).toBeDefined();
});

test("failed listing reports fallback except when forbidden, and a web agent never falls back to Copilot", async () => {
  const loaded = config();
  const fail = async () => { throw new Error("offline"); };
  expect(await workerRouter(chief, loaded, [], fail)(explorer, undefined, 1)).toMatchObject({ ...chief, reason: "chief fallback: model listing failed" });
  const web = { ...explorer, tools: ["web_search"] };
  expect(await workerRouter({ provider: "copilot", model: "main" }, loaded, [], fail)(web, undefined, 1)).toHaveProperty("problem");
  loaded.settings.workers.allowedModels = [];
  expect(await workerRouter(chief, loaded, [], fail)(explorer, undefined, 1)).toHaveProperty("problem");
});
