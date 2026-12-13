/**
 * Model roles and a pinned model (milestone twelve, ticket 01; ADR-0026): resolving a role or
 * provider/model through the settings, the settings' checks, and choosing by role from the composer
 * (`Session.switchModel` with a role reason, and `POST /api/sessions/:id/model { role }`) and from a
 * worker job (`delegate` with `model: "<role>"`). Every switch records its reason.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setCredential } from "../src/credentials.ts";
import type { RunnerEvent } from "../src/events.ts";
import { loadExtensions, noExtensions } from "../src/extensions.ts";
import { exchange } from "../src/exchange.ts";
import { connect } from "../src/gateway.ts";
import { defaultModel, fallbacksFor, resolveModel, roleList, type ModelsSettings } from "../src/model-roles.ts";
import { modelInEffect } from "../src/model-switch.ts";
import { checkRecord } from "../src/rebuild-check.ts";
import { newSessionId, readEvents, type SessionEvent } from "../src/record.ts";
import { Session } from "../src/runner.ts";
import { ConfigError, loadSettings, settingProblem, writeSetting } from "../src/settings.ts";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { checkRecords, sandbox, serve, type Sandbox, type Served } from "./harness.ts";

const models = (over: Partial<ModelsSettings> = {}): ModelsSettings => ({ roles: {}, pin: null, fallbacks: [], ...over });

describe("resolution (pure)", () => {
  const roles = { explore: "anthropic/claude-haiku-4-5", review: "codex/gpt-5.5", implement: "copilot/claude-sonnet-4.5" };

  test("a role resolves through models.roles; provider/model stands as written", () => {
    expect(resolveModel("explore", models({ roles }))).toEqual({ provider: "anthropic", model: "claude-haiku-4-5", role: "explore" });
    expect(resolveModel(" review ", models({ roles }))).toEqual({ provider: "codex", model: "gpt-5.5", role: "review" });
    expect(resolveModel("copilot/gpt-4.1", models({ roles }))).toEqual({ provider: "copilot", model: "gpt-4.1" });
    // A model id may hold slashes after the provider.
    expect(resolveModel("copilot/org/model", models())).toEqual({ provider: "copilot", model: "org/model" });
  });

  test("a role the settings do not map, or a name that is neither, is a clear problem", () => {
    expect(resolveModel("review", models())).toEqual({ problem: expect.stringContaining('"review" is not a role the settings map to a model (set "models.roles"') });
    expect(resolveModel("test", models({ roles }))).toEqual({ problem: expect.stringContaining("(they map explore, review, implement)") });
    expect(resolveModel("nope/x", models())).toEqual({ problem: expect.stringContaining("names no provider qm has") });
    expect(resolveModel("two words", models())).toEqual({ problem: expect.stringContaining("is neither a role nor provider/model") });
  });

  test("a pin answers for every role, mapped or not; provider/model is still as written", () => {
    const pinned = models({ roles, pin: "anthropic/claude-opus-4-7" });
    expect(resolveModel("explore", pinned)).toEqual({ provider: "anthropic", model: "claude-opus-4-7", role: "explore", pinned: true });
    expect(resolveModel("anything", pinned)).toEqual({ provider: "anthropic", model: "claude-opus-4-7", role: "anything", pinned: true });
    expect(resolveModel("codex/gpt-5.5", pinned)).toEqual({ provider: "codex", model: "gpt-5.5" });
    expect(roleList(pinned).map((r) => `${r.role}=${r.provider}/${r.model}`)).toEqual([
      "explore=anthropic/claude-opus-4-7",
      "review=anthropic/claude-opus-4-7",
      "implement=anthropic/claude-opus-4-7",
    ]);
  });

  test("a new session's default: the pin, else the implement role, else provider and model", () => {
    const plain = { provider: "anthropic" as const, model: "claude-sonnet-4-5" };
    expect(defaultModel({ ...plain, models: models() })).toEqual({ provider: "anthropic", model: "claude-sonnet-4-5" });
    expect(defaultModel({ ...plain, models: models({ roles }) })).toEqual({ provider: "copilot", model: "claude-sonnet-4.5", role: "implement" });
    expect(defaultModel({ ...plain, models: models({ roles, pin: "codex/gpt-5.5" }) })).toMatchObject({ provider: "codex", model: "gpt-5.5", pinned: true });
    expect(defaultModel({ provider: null, model: null, models: models() })).toBeUndefined();
  });

  test("fallbacks: by model or role, by kind, in order, never back to one tried", () => {
    const routed = models({
      roles,
      fallbacks: [
        { from: "anthropic/claude-sonnet-4-5", to: "anthropic/claude-haiku-4-5", on: ["rate_limit"] },
        { from: "implement", to: "review" },
        { from: "anthropic/claude-sonnet-4-5", to: "copilot/gpt-4.1", on: ["overloaded"] },
      ],
    });
    const sonnet = { provider: "anthropic" as const, model: "claude-sonnet-4-5" };
    expect(fallbacksFor(sonnet, undefined, "rate_limit", routed)).toEqual([{ provider: "anthropic", model: "claude-haiku-4-5" }]);
    expect(fallbacksFor(sonnet, undefined, "overloaded", routed)).toEqual([{ provider: "copilot", model: "gpt-4.1" }]);
    // Running for the implement role: its rule applies too, after the model's own; the role the fallback resolves by is kept.
    expect(fallbacksFor(sonnet, "implement", "rate_limit", routed)).toEqual([
      { provider: "anthropic", model: "claude-haiku-4-5", role: "implement" },
      { provider: "codex", model: "gpt-5.5", role: "review" },
    ]);
    expect(fallbacksFor(sonnet, "implement", "rate_limit", routed, ["anthropic/claude-haiku-4-5"])).toEqual([{ provider: "codex", model: "gpt-5.5", role: "review" }]);
    expect(fallbacksFor({ provider: "codex", model: "gpt-5.5" }, undefined, "rate_limit", routed)).toEqual([]);
  });
});

describe("settings", () => {
  let root: string;
  const saved = process.env.QM_HOME;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "qm-roles-settings-"));
    process.env.QM_HOME = join(root, "home");
    mkdirSync(join(root, "work", ".quartermaster"), { recursive: true });
  });
  afterEach(() => {
    if (saved === undefined) delete process.env.QM_HOME;
    else process.env.QM_HOME = saved;
    rmSync(root, { recursive: true, force: true });
  });
  const project = (config: unknown) => writeFileSync(join(root, "work", ".quartermaster", "config.json"), JSON.stringify(config));

  test("models are settings: defaults, layered key by key, roles and fallbacks replaced whole", () => {
    expect(loadSettings(join(root, "work")).settings.models).toEqual({ auto: null, roles: {}, pin: null, fallbacks: [] });
    writeSetting(join(root, "home", "config.json"), "models.roles", { explore: "anthropic/claude-haiku-4-5", review: "codex/gpt-5.5" });
    writeSetting(join(root, "home", "config.json"), "models.pin", "anthropic/claude-opus-4-7");
    project({ models: { roles: { implement: "copilot/gpt-4.1" }, fallbacks: [{ from: "implement", to: "anthropic/claude-haiku-4-5", on: ["rate_limit"] }] } });
    const loaded = loadSettings(join(root, "work"));
    expect(loaded.settings.models).toEqual({
      auto: null,
      roles: { implement: "copilot/gpt-4.1" },
      pin: "anthropic/claude-opus-4-7",
      fallbacks: [{ from: "implement", to: "anthropic/claude-haiku-4-5", on: ["rate_limit"] }],
    });
    expect(loaded.sources["models.roles"]).toBe("project");
    expect(loaded.sources["models.pin"]).toBe("user");
  });

  test("a wrong value is refused, naming the file and what is wrong", () => {
    const refused = (config: unknown) => {
      project(config);
      try {
        loadSettings(join(root, "work"));
      } catch (error) {
        expect(error).toBeInstanceOf(ConfigError);
        return (error as Error).message;
      }
      throw new Error("not refused");
    };
    expect(refused({ models: { roles: { explore: "haiku" } } })).toContain('has a "models.roles" that has a role "explore" that is not provider/model');
    expect(refused({ models: { roles: { "a/b": "anthropic/x" } } })).toContain('has a role "a/b" that is not a name');
    expect(refused({ models: { roles: [] } })).toContain('"models.roles" that is not an object of roles');
    expect(refused({ models: { pin: "openai/gpt" } })).toContain('"models.pin" that names no provider qm has');
    expect(refused({ models: { fallbacks: {} } })).toContain('"models.fallbacks" that is not a list of fallbacks');
    expect(refused({ models: { fallbacks: [{ from: "implement" }] } })).toContain('has fallback 1 with no "to"');
    expect(refused({ models: { fallbacks: [{ from: "implement", to: "x/y" }] } })).toContain('has fallback 1 whose "to" names no provider');
    expect(refused({ models: { fallbacks: [{ from: "implement", to: "review", on: ["server_error"] }] } })).toContain('whose "on" is not a list of "rate_limit" and "overloaded"');
    expect(refused({ models: { fallbacks: [{ from: "implement", to: "review", when: 1 }] } })).toContain('with "when", which a fallback does not take');
    expect(settingProblem("models.pin", null)).toBeUndefined();
  });
});

describe("choosing by role", () => {
  let fake: FakeProvider;
  let root: string;
  let work: string;
  const saved = { home: process.env.QM_HOME, base: process.env.QM_ANTHROPIC_BASE_URL, agents: process.env.QM_AGENTS_HOME };
  const sessionsDir = () => join(root, "home", "sessions");
  const recordFiles = () => (existsSync(sessionsDir()) ? readdirSync(sessionsDir()).filter((f) => f.endsWith(".jsonl")).map((f) => join(sessionsDir(), f)) : []);

  beforeEach(() => {
    fake = startFakeProvider();
    root = mkdtempSync(join(tmpdir(), "qm-roles-"));
    work = join(root, "work");
    mkdirSync(join(work, ".quartermaster"), { recursive: true });
    process.env.QM_HOME = join(root, "home");
    process.env.QM_AGENTS_HOME = join(root, "agents");
    process.env.QM_ANTHROPIC_BASE_URL = fake.url;
    setCredential("anthropic", { kind: "api-key", key: "sk-ant-test-0000-not-a-real-key" });
    writeFileSync(
      join(work, ".quartermaster", "config.json"),
      JSON.stringify({ models: { roles: { explore: "anthropic/claude-haiku-4-5", review: "anthropic/claude-opus-4-7" } } }),
    );
  });

  afterEach(async () => {
    fake.release();
    await fake.stop();
    for (const [key, value] of [["QM_HOME", saved.home], ["QM_ANTHROPIC_BASE_URL", saved.base], ["QM_AGENTS_HOME", saved.agents]] as const) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    try {
      checkRecords(recordFiles());
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  const recordOf = (id: string): SessionEvent[] => readEvents(join(sessionsDir(), `${id}.jsonl`));

  test("a switch by role records why; the model menu lists the roles; the developer's own pick says so too", async () => {
    const events: RunnerEvent[] = [];
    const settings = loadSettings(work);
    const s = new Session({ connection: await connect("anthropic", "claude-sonnet-4-5"), cwd: work, settings, onEvent: (e) => events.push(e), extensions: noExtensions(newSessionId()) });
    expect(s.modelChoice).toMatchObject({
      roles: [
        { role: "explore", provider: "anthropic", model: "claude-haiku-4-5" },
        { role: "review", provider: "anthropic", model: "claude-opus-4-7" },
      ],
      pin: null,
    });
    expect(s.modelChoice.role).toBeUndefined();

    const explore = resolveModel("explore", settings.settings.models);
    if ("problem" in explore) throw new Error(explore.problem);
    expect(s.switchModel(await connect(explore.provider, explore.model), {}, { kind: "role", role: "explore" })).toMatchObject({ model: "claude-haiku-4-5", role: "explore" });
    expect(events.at(-1)).toMatchObject({ type: "model_changed", model: "claude-haiku-4-5", reason: { kind: "role", role: "explore" } });
    fake.script({ chunks: ["Exploring."] });
    expect(await s.turn("look around")).toBe(true);
    expect(fake.requests.at(-1)!.json.model).toBe("claude-haiku-4-5");

    // The developer's own pick: no role in effect after it.
    expect(s.switchModel(await connect("anthropic", "claude-sonnet-4-5")).role).toBeUndefined();
    s.end("user_exit");

    const record = recordOf(s.record.sessionId);
    const changes = record.filter((e) => e.type === "model_changed");
    expect(changes.map((e) => e.reason)).toEqual([{ kind: "role", role: "explore" }, { kind: "developer" }]);
    expect(checkRecord(record)).toEqual([]);
    const lines = exchange(record).filter((item) => item.kind === "model_changed").map((item) => (item as { text: string }).text);
    expect(lines[0]).toMatch(/^Switched to claude-haiku-4-5 \(Anthropic\), thinking .+ for the explore role$/);
    expect(lines[1]).not.toContain("role");
    expect(modelInEffect(record, changes[1]!.seq)).toMatchObject({ model: "claude-haiku-4-5", role: "explore" });
    expect(modelInEffect(record).role).toBeUndefined();
  });

  test("a worker job may name a role: it runs on the role's model, recorded as its start's role", async () => {
    fake.script(
      { chunks: [], toolUse: { id: "call_r1", name: "delegate", input: { jobs: [{ brief: "Find ROLE-JOB.", model: "explore" }] } } },
      { chunks: ["Found ROLE-JOB."], match: "ROLE-JOB" },
      { chunks: ["Done."] },
    );
    const settings = loadSettings(work);
    const sessionId = newSessionId();
    const events: RunnerEvent[] = [];
    const s = new Session({
      connection: await connect("anthropic", "claude-sonnet-4-5"),
      cwd: work,
      settings,
      onEvent: (e) => events.push(e),
      extensions: await loadExtensions({ cwd: work, settings, model: "claude-sonnet-4-5", sessionId }),
    });
    expect(await s.turn("delegate it")).toBe(true);
    s.end("user_exit");
    const result = events.find((e) => e.type === "tool_result" && e.name === "delegate") as Extract<RunnerEvent, { type: "tool_result" }>;
    expect(result.isError).toBe(false);
    expect(result.text).toContain("anthropic/claude-haiku-4-5)\n\nFound ROLE-JOB.");
    const worker = recordFiles().map(readEvents).find((r) => r.find((e) => e.type === "started_from")?.kind === "brief")!;
    expect(worker[0]).toMatchObject({ type: "session_start", provider: "anthropic", model: "claude-haiku-4-5", role: "explore" });
    expect(modelInEffect(worker).role).toBe("explore");
    expect(fake.requests.find((r) => new TextDecoder().decode(r.bytes).includes("ROLE-JOB") && r.json.model === "claude-haiku-4-5")).toBeDefined();
  });

  test("a job naming a role the settings do not map starts no worker, and says why", async () => {
    fake.script(
      { chunks: [], toolUse: { id: "call_r2", name: "delegate", input: { jobs: [{ brief: "x", model: "implement" }] } } },
      { chunks: ["Understood."] },
    );
    const settings = loadSettings(work);
    const events: RunnerEvent[] = [];
    const s = new Session({
      connection: await connect("anthropic", "claude-sonnet-4-5"),
      cwd: work,
      settings,
      onEvent: (e) => events.push(e),
      extensions: await loadExtensions({ cwd: work, settings, model: "claude-sonnet-4-5", sessionId: newSessionId() }),
    });
    expect(await s.turn("delegate it")).toBe(true);
    s.end("user_exit");
    const result = events.find((e) => e.type === "tool_result" && e.name === "delegate") as Extract<RunnerEvent, { type: "tool_result" }>;
    expect(result.isError).toBe(true);
    expect(result.text).toContain('No worker was started. Job 1: "implement" is not a role the settings map to a model (they map explore, review)');
  });
});

describe("the composer's model menu, by role, through qm serve", () => {
  let fake: FakeProvider;
  let box: Sandbox;
  let core: Served | undefined;

  beforeEach(async () => {
    fake = startFakeProvider();
    box = sandbox();
    await box.run(["login", "anthropic"], "sk-ant-test-0000-not-a-real-key\n");
    mkdirSync(join(box.work, ".quartermaster"), { recursive: true });
    writeFileSync(join(box.work, ".quartermaster", "config.json"), JSON.stringify({ models: { roles: { review: "anthropic/claude-opus-4-7", implement: "anthropic/claude-sonnet-4-5" } } }));
    core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url, QM_RETRY_BASE_MS: "0" });
  });

  afterEach(async () => {
    await core?.stop();
    core = undefined;
    await fake.stop();
    box.cleanup();
  });

  const post = (path: string, body: unknown) => core!.api(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

  test("POST /model { role } switches to the role's model, recorded with the role; an unmapped role is a 400", async () => {
    // The new-session form's defaults: the implement role's model.
    expect(await core!.json(`/api/start-defaults?cwd=${encodeURIComponent(box.work)}`)).toMatchObject({ provider: "anthropic", model: "claude-sonnet-4-5" });
    const started = await post("/api/sessions", { provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "ask" });
    const { id, session }: any = await started.json();
    expect(session.modelChoice.roles).toEqual([
      { role: "review", provider: "anthropic", model: "claude-opus-4-7" },
      { role: "implement", provider: "anthropic", model: "claude-sonnet-4-5" },
    ]);

    const switched = await post(`/api/sessions/${id}/model`, { role: "review" });
    expect(switched.status).toBe(200);
    expect(((await switched.json()) as any).session.modelChoice).toMatchObject({ model: "claude-opus-4-7", role: "review" });

    const unmapped = await post(`/api/sessions/${id}/model`, { role: "explore" });
    expect(unmapped.status).toBe(400);
    expect(((await unmapped.json()) as any).error).toContain('"explore" is not a role the settings map to a model');
    expect((await post(`/api/sessions/${id}/model`, { role: "review", provider: "anthropic", model: "x" })).status).toBe(400);

    await post(`/api/sessions/${id}/end`, {});
    const record = readFileSync(join(box.home, "sessions", `${id}.jsonl`), "utf8").trim().split("\n").map((line) => JSON.parse(line));
    expect(record.filter((e: any) => e.type === "model_changed").map((e: any) => e.reason)).toEqual([{ kind: "role", role: "review" }]);
  });
});
