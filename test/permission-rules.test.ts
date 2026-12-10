import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { commandParts, matchRules, prefixMatches, proposePrefix, type SourcedRule } from "../src/permission-rules.ts";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { sandbox, serve, type Sandbox, type Served } from "./harness.ts";

/**
 * Ticket 04: "always allow" rules and the yolo level, over `qm run` (pipes)
 * and `qm serve` (HTTP), against the fake provider in a throwaway QM_HOME.
 */

const KEY = "sk-ant-test-0000-not-a-real-key";
const RUN = ["run", "--provider", "anthropic", "--model", "claude-sonnet-4-5"];
const SONNET = { provider: "anthropic", model: "claude-sonnet-4-5" };
const ASKED = "Allow? [y]es · [n]o · [a]lways";

let fake: FakeProvider;
let box: Sandbox;
let env: Record<string, string>;
let core: Served | undefined;

beforeEach(async () => {
  fake = startFakeProvider();
  box = sandbox();
  env = { QM_ANTHROPIC_BASE_URL: fake.url };
  await box.run(["login", "anthropic"], KEY + "\n");
});

afterEach(async () => {
  fake.release();
  await core?.stop();
  core = undefined;
  await fake.stop();
  box.cleanup();
});

const projectRules = () => join(box.work, ".quartermaster", "permissions.json");
const userRules = () => join(box.home, "permissions.json");
const writeRules = (file: string, rules: unknown[]) => {
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, JSON.stringify({ rules }));
};
const readRules = (file: string) => JSON.parse(readFileSync(file, "utf8")).rules;
const permissionsOf = (events: any[]) => events.filter((e) => e.type === "permission");
const shell = (id: string, command: string) => ({ chunks: [], toolUse: { id, name: "shell", input: { command } } });
const write = (id: string, path: string, content: string) => ({ chunks: [], toolUse: { id, name: "write", input: { path, content } } });
const times = (text: string, part: string) => text.split(part).length - 1;

// ------------------------------------------------------------------ qm run

test("qm run: [a]lways on a command saves a prefix rule in the project, and the same command is not asked again, then or in the next session", async () => {
  fake.script(
    shell("toolu_s1", "Write-Output first"),
    { chunks: ["Ran."] },
    shell("toolu_s2", "Write-Output second"),
    { chunks: ["Ran again."] },
  );

  // "a", then the prefix: the proposal is the first two words, and the developer types a shorter one.
  const result = await box.run(RUN, "go\na\nWrite-Output\nagain\n", env);

  expect(result.code).toBe(0);
  expect(times(result.stdout, ASKED)).toBe(1);
  expect(result.stdout).toContain('Always allow commands starting with (Enter for "Write-Output first"): ');
  expect(result.stdout).toContain(`(always allowed from now on: shell commands starting with "Write-Output", saved in ${projectRules()})`);
  expect(readRules(projectRules())).toEqual([{ tool: "shell", prefix: "Write-Output" }]);

  const [asked, byRule] = permissionsOf(box.records()[0]!);
  expect(asked).toMatchObject({
    toolCallId: "toolu_s1", decision: "allowed", by: "user", how: "asked",
    saved: { tool: "shell", prefix: "Write-Output", source: "project", file: projectRules() },
  });
  expect(byRule).toMatchObject({
    toolCallId: "toolu_s2", decision: "allowed", by: "rule", how: "rule",
    rules: [{ tool: "shell", prefix: "Write-Output", source: "project", file: projectRules() }],
  });
  // Both ran; the answers were not taken as turns.
  const results = box.records()[0]!.filter((e) => e.type === "tool_result").map((e: any) => e.message.content[0].text);
  expect(results[0]).toContain("first");
  expect(results[1]).toContain("second");
  expect(box.records()[0]!.filter((e) => e.type === "user_message")).toHaveLength(2);
  // The rule was made during the session: its start listed no project files.
  expect((box.records()[0]![0] as any).projectFiles).toEqual([]);

  // A new session in the folder uses the rule, and lists the file it came from.
  fake.script(shell("toolu_s3", "Write-Output third"), { chunks: ["Ran."] });
  const next = await box.run(RUN, "go\n", env);
  expect(next.stdout).not.toContain(ASKED);
  expect(next.stderr).toContain("Project files: .quartermaster/permissions.json");
  const second = box.records().find((events) => events.some((e: any) => e.toolCallId === "toolu_s3"))!;
  expect((second[0] as any).projectFiles).toEqual([".quartermaster/permissions.json"]);
  expect(permissionsOf(second)[0]).toMatchObject({ how: "rule", rules: [{ prefix: "Write-Output", source: "project" }] });
}, 60_000);

test("qm run: Enter at the prefix question takes the proposal, and always with the prefix on one line works too; a write's always covers every write", async () => {
  fake.script(
    shell("toolu_s1", "Write-Output   hello  world"),
    { chunks: [], toolUse: { id: "toolu_s2", name: "shell", input: { command: "git --version" } } },
    write("toolu_w1", "a.txt", "a"),
    write("toolu_w2", "b.txt", "b"),
    { chunks: ["Done."] },
  );

  const result = await box.run(RUN, "go\na\n\nalways git --version\na\n", env);

  expect(result.code).toBe(0);
  // Three prompts: the two commands and the first write. The second write went by rule.
  expect(times(result.stdout, ASKED)).toBe(3);
  expect(readRules(projectRules())).toEqual([
    { tool: "shell", prefix: "Write-Output hello" },
    { tool: "shell", prefix: "git --version" },
    { tool: "write" },
  ]);
  expect(readFileSync(join(box.work, "b.txt"), "utf8")).toBe("b");
  expect(permissionsOf(box.records()[0]!).map((p) => [p.toolCallId, p.how])).toEqual([
    ["toolu_s1", "asked"], ["toolu_s2", "asked"], ["toolu_w1", "asked"], ["toolu_w2", "rule"],
  ]);
}, 60_000);

test("qm run: a prefix matches at a word boundary only", async () => {
  writeRules(projectRules(), [{ tool: "shell", prefix: "Write-Output hi" }]);
  fake.script(
    shell("toolu_s1", "Write-Output hi there"),
    shell("toolu_s2", "Write-Output hi"),
    shell("toolu_s3", "Write-Output hiya"),
    { chunks: ["Done."] },
  );

  const result = await box.run(RUN, "go\nn\n", env);

  expect(result.code).toBe(0);
  expect(times(result.stdout, ASKED)).toBe(1);
  expect(permissionsOf(box.records()[0]!).map((p) => [p.toolCallId, p.how, p.decision])).toEqual([
    ["toolu_s1", "rule", "allowed"], ["toolu_s2", "rule", "allowed"], ["toolu_s3", "asked", "denied"],
  ]);
}, 60_000);

test("qm run: a chained command is let through only when every part matches a rule; otherwise it asks", async () => {
  writeFileSync(join(box.work, "keep.txt"), "kept");
  writeRules(projectRules(), [{ tool: "shell", prefix: "Write-Output" }, { tool: "shell", prefix: "Get-Date" }]);
  fake.script(
    shell("toolu_ok", "Write-Output a; Get-Date | Write-Output"),
    shell("toolu_semi", "Write-Output a; Remove-Item keep.txt"),
    shell("toolu_and", "Write-Output a && Remove-Item keep.txt"),
    shell("toolu_pipe", "Write-Output keep.txt | Remove-Item"),
    shell("toolu_line", "Write-Output a\nRemove-Item keep.txt"),
    shell("toolu_sub", "Write-Output $(Remove-Item keep.txt)"),
    shell("toolu_paren", "Write-Output (Remove-Item keep.txt)"),
    shell("toolu_tick", "Write-Output a `\nRemove-Item keep.txt"),
    shell("toolu_redirect", "Write-Output gone > keep.txt"),
    { chunks: ["Done."] },
  );

  const result = await box.run(RUN, "go\nn\nn\nn\nn\nn\nn\nn\nn\n", env);

  expect(result.code).toBe(0);
  expect(readFileSync(join(box.work, "keep.txt"), "utf8")).toBe("kept");
  const decisions = permissionsOf(box.records()[0]!);
  expect(decisions[0]).toMatchObject({ toolCallId: "toolu_ok", how: "rule", rules: [{ prefix: "Write-Output" }, { prefix: "Get-Date" }] });
  expect(decisions.slice(1).map((p) => [p.how, p.decision])).toEqual(Array(8).fill(["asked", "denied"]));
  expect(times(result.stdout, ASKED)).toBe(8);
}, 90_000);

test("qm run: the user's rules apply everywhere and the project's in its folder, each recorded with its file; every decision says how", async () => {
  writeRules(userRules(), [{ tool: "write" }]);
  writeRules(projectRules(), [{ tool: "shell", prefix: "Write-Output" }]);
  writeFileSync(join(box.work, "notes.txt"), "hello");
  fake.script(
    { chunks: [], toolUse: { id: "toolu_r1", name: "read", input: { path: "notes.txt" } } },
    write("toolu_w1", "a.txt", "a"),
    shell("toolu_s1", "Write-Output ok"),
    shell("toolu_s2", "Get-Date"),
    { chunks: ["Done."] },
  );

  const result = await box.run(RUN, "go\ny\n", env);

  expect(result.code).toBe(0);
  const events = box.records()[0]!;
  expect((events[0] as any).projectFiles).toEqual([".quartermaster/permissions.json"]);
  expect(permissionsOf(events).map(({ toolCallId, decision, by, how, rules }) => ({ toolCallId, decision, by, how, ...(rules ? { rules } : {}) }))).toEqual([
    { toolCallId: "toolu_r1", decision: "allowed", by: "read_only", how: "read_only" },
    { toolCallId: "toolu_w1", decision: "allowed", by: "rule", how: "rule", rules: [{ tool: "write", source: "user", file: userRules() }] },
    { toolCallId: "toolu_s1", decision: "allowed", by: "rule", how: "rule", rules: [{ tool: "shell", prefix: "Write-Output", source: "project", file: projectRules() }] },
    { toolCallId: "toolu_s2", decision: "allowed", by: "user", how: "asked" },
  ]);
  // Every call has its decision.
  expect(events.filter((e) => e.type === "tool_call")).toHaveLength(4);
}, 60_000);

test("qm run: a rule file that cannot be used stops the session before anything is recorded, naming the file", async () => {
  mkdirSync(join(box.work, ".quartermaster"), { recursive: true });
  writeFileSync(projectRules(), JSON.stringify({ rules: [{ tool: "write", prefix: "x" }] }));

  const result = await box.run(RUN, "hello\n", env);

  expect(result.code).toBe(1);
  expect(result.stderr).toContain(`the config file ${projectRules()} has a rule (number 1) that has a "prefix", which only a shell rule may have`);
  expect(box.recordFiles()).toHaveLength(0);
  expect(fake.requests).toHaveLength(0);
});

test("qm run: --permissions yolo never asks, warns at start, and records the level and each decision as yolo", async () => {
  fake.script(
    write("toolu_w1", "a.txt", "a"),
    shell("toolu_s1", "Write-Output yolo; Set-Content -Path b.txt -Value b"),
    { chunks: ["Done."] },
  );

  const result = await box.run([...RUN, "--permissions", "yolo"], "go\n", env);

  expect(result.code).toBe(0);
  expect(result.stdout).not.toContain("Allow?");
  expect(result.stderr).toContain("qm: warning: permission level yolo: every write, edit and command runs without asking.");
  expect(readFileSync(join(box.work, "a.txt"), "utf8")).toBe("a");
  expect(readFileSync(join(box.work, "b.txt"), "utf8").trim()).toBe("b");
  const events = box.records()[0]!;
  expect((events[0] as any).permissionLevel).toBe("yolo");
  expect(permissionsOf(events).map((p) => [p.toolCallId, p.decision, p.by, p.how])).toEqual([
    ["toolu_w1", "allowed", "level", "yolo"],
    ["toolu_s1", "allowed", "level", "yolo"],
  ]);
}, 60_000);

test("qm run: yolo can be the default level in config.json", async () => {
  writeFileSync(join(box.home, "config.json"), JSON.stringify({ permissionLevel: "yolo" }));
  fake.script(write("toolu_w1", "a.txt", "a"), { chunks: ["Done."] });

  const result = await box.run(RUN, "go\n", env);

  expect(result.code).toBe(0);
  expect(result.stderr).toContain("permission level yolo");
  expect(permissionsOf(box.records()[0]!)[0]).toMatchObject({ how: "yolo" });
});

// ---------------------------------------------------------------- qm serve

const startCore = async () => (core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url, QM_RETRY_BASE_MS: "0" }));
const post = (path: string, body: unknown) =>
  core!.api(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const recordOf = (id: string) => readFileSync(join(box.home, "sessions", `${id}.jsonl`), "utf8").trim().split("\n").map((line) => JSON.parse(line));

async function start(fields: Record<string, unknown> = {}): Promise<any> {
  const response = await post("/api/sessions", { ...SONNET, cwd: box.work, permissionLevel: "ask", ...fields });
  const body: any = await response.json();
  if (response.status !== 201) throw new Error(`start: ${response.status} ${JSON.stringify(body)}`);
  return body;
}

/** Wait until the record holds an event that fits; return the record. */
async function recordUntil(id: string, fits: (event: any) => boolean, ms = 20_000): Promise<any[]> {
  for (const deadline = Date.now() + ms; Date.now() < deadline; await Bun.sleep(20)) {
    const events = recordOf(id);
    if (events.some(fits)) return events;
  }
  throw new Error(`no such event in ${JSON.stringify(recordOf(id))}`);
}

/** Answer a prompt once it waits. */
async function answer(id: string, toolCallId: string, body: Record<string, unknown>): Promise<Response> {
  await recordUntil(id, (e) => e.type === "tool_call" && e.toolCallId === toolCallId);
  for (const deadline = Date.now() + 20_000; Date.now() < deadline; await Bun.sleep(20)) {
    const response = await post(`/api/sessions/${id}/permissions/${toolCallId}`, body);
    if (response.status !== 404) return response;
  }
  throw new Error(`the prompt for ${toolCallId} was never asked`);
}

test("qm serve: answering always with a prefix saves the rule, and the next matching command is not asked", async () => {
  fake.script(
    shell("toolu_s1", "Write-Output first"),
    { chunks: ["Ran."] },
    shell("toolu_s2", "Write-Output second"),
    { chunks: ["Ran again."] },
  );
  await startCore();
  const { id } = await start();

  await post(`/api/sessions/${id}/messages`, { text: "go" });
  // Refused: a prefix with another answer, and one that chains commands.
  expect((await answer(id, "toolu_s1", { answer: "allow", prefix: "Write-Output" })).status).toBe(400);
  const chained = await answer(id, "toolu_s1", { answer: "always", prefix: "Write-Output; Remove-Item x" });
  expect(chained.status).toBe(400);
  expect(((await chained.json()) as any).error).toContain("chains commands");
  const answered = await answer(id, "toolu_s1", { answer: "always", prefix: "Write-Output" });
  expect(answered.status).toBe(200);
  expect(await answered.json()).toEqual({ toolCallId: "toolu_s1", answer: "always", prefix: "Write-Output" });
  await recordUntil(id, (e) => e.type === "turn_usage");

  await post(`/api/sessions/${id}/messages`, { text: "again" });
  const events = await recordUntil(id, (e) => e.type === "turn_usage" && e.turn === 2);

  expect(readRules(projectRules())).toEqual([{ tool: "shell", prefix: "Write-Output" }]);
  expect(permissionsOf(events).map((p) => [p.toolCallId, p.how, p.saved?.prefix ?? p.rules?.[0]?.prefix])).toEqual([
    ["toolu_s1", "asked", "Write-Output"],
    ["toolu_s2", "rule", "Write-Output"],
  ]);
}, 60_000);

test("qm serve: always with no prefix proposes the command's first words; always on a write covers every write", async () => {
  fake.script(
    shell("toolu_s1", "Write-Output first"),
    write("toolu_w1", "a.txt", "a"),
    write("toolu_w2", "b.txt", "b"),
    { chunks: ["Done."] },
  );
  await startCore();
  const { id } = await start();

  await post(`/api/sessions/${id}/messages`, { text: "go" });
  expect((await answer(id, "toolu_s1", { answer: "always" })).status).toBe(200);
  // A prefix is for a shell rule only.
  expect((await answer(id, "toolu_w1", { answer: "always", prefix: "x" })).status).toBe(400);
  expect((await answer(id, "toolu_w1", { answer: "always" })).status).toBe(200);
  const events = await recordUntil(id, (e) => e.type === "turn_usage");

  expect(readFileSync(join(box.work, "b.txt"), "utf8")).toBe("b");
  expect(readRules(projectRules())).toEqual([{ tool: "shell", prefix: "Write-Output first" }, { tool: "write" }]);
  expect(permissionsOf(events).map((p) => [p.toolCallId, p.how])).toEqual([["toolu_s1", "asked"], ["toolu_w1", "asked"], ["toolu_w2", "rule"]]);
}, 60_000);

test("qm serve: a session started at yolo shows its level, asks nothing and records yolo", async () => {
  fake.script(shell("toolu_s1", "Set-Content -Path made.txt -Value y"), { chunks: ["Done."] });
  await startCore();

  expect((await post("/api/sessions", { ...SONNET, cwd: box.work, permissionLevel: "everything" })).status).toBe(400);
  const started = await start({ permissionLevel: "yolo" });
  expect(started.session.permissionLevel).toBe("yolo");
  await post(`/api/sessions/${started.id}/messages`, { text: "go" });
  const events = await recordUntil(started.id, (e) => e.type === "turn_usage");

  expect(events[0]).toMatchObject({ type: "session_start", permissionLevel: "yolo" });
  expect(existsSync(join(box.work, "made.txt"))).toBe(true);
  expect(permissionsOf(events)).toEqual([expect.objectContaining({ toolCallId: "toolu_s1", decision: "allowed", by: "level", how: "yolo" })]);
}, 60_000);

// ---------------------------------------------------- the rules API (ticket 12)

test("the rule-matching functions ticket 12 uses: boundaries, chains, proposals", () => {
  expect(prefixMatches("bun test", "bun test")).toBe(true);
  expect(prefixMatches("bun test", "bun test x")).toBe(true);
  expect(prefixMatches("bun  test", "bun test   x")).toBe(true);
  expect(prefixMatches("bun test", "bun testing")).toBe(false);
  expect(prefixMatches("bun test", "bun")).toBe(false);
  expect(prefixMatches("bun test", "Bun test")).toBe(false);

  expect(commandParts("a && b || c; d | e & f\ng")).toEqual(["a", "b", "c", "d", "e", "f", "g"]);
  expect(commandParts("bun test 2>&1")).toEqual(["bun test"]);
  for (const hidden of ["a $(b)", "a `b`", "a (b)", "a > f", "a < f", "a ${x}"]) expect(commandParts(hidden)).toBeUndefined();

  expect(proposePrefix("bun test src/x.test.ts")).toBe("bun test");
  expect(proposePrefix("git status")).toBe("git status");
  expect(proposePrefix("ls -la")).toBe("ls");
  expect(proposePrefix("cat ./x")).toBe("cat");
  expect(proposePrefix("bun test && rm -rf x")).toBe("bun test");

  const rules: SourcedRule[] = [
    { rule: { tool: "shell", prefix: "bun test" }, source: "project", file: "p" },
    { rule: { tool: "shell", prefix: "git status" }, source: "user", file: "u" },
    { rule: { tool: "edit" }, source: "user", file: "u" },
  ];
  expect(matchRules(rules, "shell", { command: "bun test && git status" })?.map((r) => r.file)).toEqual(["p", "u"]);
  expect(matchRules(rules, "shell", { command: "bun test && git push" })).toBeUndefined();
  expect(matchRules(rules, "edit", { path: "x" })?.[0]?.rule).toEqual({ tool: "edit" });
  expect(matchRules(rules, "write", { path: "x" })).toBeUndefined();
});
