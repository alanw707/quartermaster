import { afterEach, beforeEach, expect, test } from "bun:test";
import { chromium } from "playwright-core";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { discardSpareShells, releaseShells, shellInvocation, spareShell, startShell, warmShell } from "../src/shell-invocation.ts";
import { startProcess } from "../src/shell-process.ts";
import { chooseShell } from "../src/tools/shell.ts";
import { eventually, sandbox, serve, type Sandbox, type Served } from "./harness.ts";

/**
 * A PowerShell's start can be held up for seconds by the system's security software (10 s measured for the
 * Store's PowerShell under a downloaded qm.exe). The core must answer meanwhile, an interrupt must not wait for
 * it, and a turn has one starting while the model thinks.
 */
const DELAY = 3000;
let box: Sandbox;
let fake: FakeProvider;
let core: Served;

beforeEach(async () => {
  box = sandbox();
  fake = startFakeProvider();
  await box.run(["login", "anthropic"], "sk-ant-test-0000-not-a-real-key\n");
});
afterEach(async () => { await core.stop(); await fake.stop(); box.cleanup(); });

const post = (path: string, body: object) =>
  core.api(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

async function start(env: Record<string, string>): Promise<string> {
  core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url, QM_SHELL_START_DELAY_MS: String(DELAY), ...env });
  const response = await post("/api/sessions", { provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "yolo" });
  return ((await response.json()) as { id: string }).id;
}
const events = () => box.records()[0]! as any[];
const secondsOf = () => {
  const at = (type: string) => Date.parse(events().find((e) => e.type === type).time);
  return (at("tool_result") - at("tool_call")) / 1000;
};
const shellCall = { chunks: ["Running it."], toolUse: { name: "shell", input: { command: "Write-Output ran" } } };

test("the core keeps answering while a shell's start is held up", async () => {
  const id = await start({ QM_SHELL_WARMUP: "0" });
  fake.script(shellCall, { chunks: ["Done."] });
  let slowest = 0;
  let done = false;
  const asking = (async () => {
    while (!done) {
      const asked = performance.now();
      await core.api("/api/folders/recent");
      slowest = Math.max(slowest, performance.now() - asked);
      await Bun.sleep(25);
    }
  })();
  await post(`/api/sessions/${id}/messages`, { text: "run it" });
  await eventually("the turn", () => events().some((e) => e.type === "turn_usage"));
  done = true;
  await asking;
  expect(events().find((e) => e.type === "tool_result").message.content[0].text).toContain("ran");
  expect(secondsOf()).toBeGreaterThanOrEqual(DELAY / 1000);
  expect(slowest).toBeLessThan(DELAY / 2);
});

test("an interrupt ends the turn without waiting for the shell to start", async () => {
  const id = await start({ QM_SHELL_WARMUP: "0" });
  fake.script(shellCall);
  await post(`/api/sessions/${id}/messages`, { text: "run it" });
  await eventually("the call", () => events().some((e) => e.type === "tool_call"));
  const asked = performance.now();
  await post(`/api/sessions/${id}/interrupt`, {});
  await eventually("the turn", () => events().some((e) => e.type === "turn_usage"));
  expect(performance.now() - asked).toBeLessThan(DELAY / 2);
});

test("a shell is started with the turn, so its start is over by the first command", async () => {
  const id = await start({ QM_SHELL_WARMUP: "1" });
  fake.script({ ...shellCall, chunks: ["Thinking", " it", " over."], chunkDelayMs: DELAY }, { chunks: ["Done."] });
  await post(`/api/sessions/${id}/messages`, { text: "run it" });
  await eventually("the turn", () => events().some((e) => e.type === "turn_usage"), { timeout: 25_000 });
  // Less than one start, which it would take without: the system may hold a new qm.exe up for longer than the delay.
  expect(secondsOf()).toBeLessThan(DELAY / 1000);
}, 30_000);

test("a shell is started while the message is written, so the first command is quick even when the model answers at once", async () => {
  const id = await start({ QM_SHELL_WARMUP: "1" });
  // Measure command entry, not the time to collect output and checkpoint the folder.
  const command = '$ran = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds(); $started = ([DateTimeOffset][Diagnostics.Process]::GetCurrentProcess().StartTime).ToUnixTimeMilliseconds(); Write-Output "started=$started ran=$ran"';
  fake.script({ ...shellCall, toolUse: { name: "shell", input: { command } } }, { chunks: ["Done."] });
  expect((await post("/api/shell/ready", { cwd: box.work })).status).toBe(202);
  await Bun.sleep(DELAY * 3);
  const submitted = Date.now();
  await post(`/api/sessions/${id}/messages`, { text: "run it" });
  await eventually("the turn", () => events().some((e) => e.type === "turn_usage"), { timeout: 25_000 });
  const record = events();
  const call = Date.parse(record.find(e => e.type === "tool_call").time);
  const output = record.find(e => e.type === "tool_result").message.content[0].text;
  const timing = /started=(\d+) ran=(\d+)/.exec(output);
  expect(timing).not.toBeNull();
  expect(Number(timing![1])).toBeLessThan(submitted);
  expect(Number(timing![2]) - call).toBeLessThan(DELAY / 2);
}, 40_000);

test("typing in the app asks for the shell", async () => {
  const id = await start({ QM_SHELL_WARMUP: "0" });
  const browser = await chromium.launch({ channel: "msedge" });
  try {
    const page = await browser.newPage();
    const asked: unknown[] = [];
    page.on("request", (request) => { if (request.url().endsWith("/api/shell/ready")) asked.push(request.postDataJSON()); });
    await page.goto(core.open);
    await page.locator(`#sidebar [data-session="${id}"]`).getByRole("link").click();
    await page.locator("#field-message").pressSequentially("run the tests");
    await eventually("the shell is asked for", () => asked.length > 0);
    // Once, not at every key.
    expect(asked.length).toBe(1);
  } finally {
    await browser.close();
  }
}, 30_000);

test("a session that ends leaves the shells to the others; the last one stops them", async () => {
  process.env.QM_SHELL_WARMUP = "1";
  try {
    core = await serve(box);
    const [one, other] = [{}, {}];
    const shell = chooseShell("powershell")!;
    warmShell(shell, one);
    warmShell(shell, other);
    const waiting = (await spareShell())!;
    releaseShells(one);
    expect((await spareShell())?.pid).toBe(waiting.pid);
    releaseShells(other);
    expect(await spareShell()).toBeUndefined();
    await waiting.exited;
  } finally {
    process.env.QM_SHELL_WARMUP = "0";
    await discardSpareShells();
  }
}, 30_000);

test("only the first shell's start is held up: commands one after another do not each wait for one", async () => {
  const id = await start({ QM_SHELL_WARMUP: "1" });
  const call = (n: number) => ({ chunks: [], toolUse: { id: `s${n}`, name: "shell", input: { command: `Write-Output ran${n}` } } });
  // Each shell once had a process of its own to start it, and the system holds up the first start of each.
  fake.script({ ...shellCall, chunks: ["a", "b"], chunkDelayMs: DELAY + 1000 }, { ...call(1), chunks: ["a", "b"], chunkDelayMs: DELAY + 1500 }, call(2), call(3), { chunks: ["Done."] });
  await post(`/api/sessions/${id}/messages`, { text: "run them" });
  await eventually("the turn", () => events().some((e) => e.type === "turn_usage"), { timeout: 40_000 });
  const results = events().filter((e) => e.type === "tool_result");
  const waits = results.map((r) => Date.parse(r.time) - Date.parse(events().find((e) => e.type === "tool_call" && e.toolCallId === r.message.toolCallId).time));
  expect(results).toHaveLength(4);
  // Less than one start each: the system may hold a new qm.exe up for longer than the delay.
  for (const wait of waits.slice(1)) expect(wait).toBeLessThan(DELAY);
}, 60_000);

test("shells stopped while their start is held up start no others", async () => {
  process.env.QM_SHELL_START_DELAY_MS = "2500";
  process.env.QM_SHELL_WARMUP = "1";
  try {
    core = await serve(box);
    warmShell(chooseShell("powershell")!, {});
    await discardSpareShells();
    await Bun.sleep(1500);
    expect(await spareShell()).toBeUndefined();
  } finally {
    delete process.env.QM_SHELL_START_DELAY_MS;
    process.env.QM_SHELL_WARMUP = "0";
  }
});

test("stopping shells that are still being written to leaves the others running", async () => {
  core = await serve(box);
  const argv = shellInvocation(chooseShell("powershell")!, "").argv;
  const open = () => startProcess(argv, box.work, { ...process.env });
  // One process starts them all, so a fault in writing to one must not end it.
  const other = await open();
  for (let n = 0; n < 24; n++) {
    const stopped = await open();
    stopped.write("#" + "x".repeat(n % 3 === 0 ? 2_000_000 : 200) + "\n", false);
    stopped.kill();
    stopped.write("1\n".repeat(50), n % 2 === 0);
    await stopped.exited;
  }
  other.write("Write-Output still-here\nexit\n", true);
  expect(await new Response(other.stdout).text()).toContain("still-here");
  expect(await other.exited).toBe(0);
}, 60_000);

test("commands started at the same moment each end, with their own output", async () => {
  const shell = chooseShell("powershell")!;
  const one = async (tag: string) => {
    const started = await startShell(shellInvocation(shell, `Write-Output ${tag}; cmd /c echo ${tag}-child`), box.work);
    const all = Promise.all([new Response(started.stdout).text(), started.exited]);
    const ended = await Promise.race([all, Bun.sleep(15_000).then(() => undefined)]);
    return ended ? [ended[0].trim().split(/\r?\n/).join(" "), ended[1]] : "never ended";
  };
  core = await serve(box);
  for (let round = 0; round < 4; round++) {
    const tags = [0, 1, 2, 3].map((n) => `r${round}n${n}`);
    expect(await Promise.all(tags.map(one))).toEqual(tags.map((tag) => [`${tag} ${tag}-child`, 0]));
  }
  await discardSpareShells();
}, 90_000);
