/**
 * How long the first command waits in the packaged Windows app, sent as soon as its window is up, and that the app
 * itself starts it (docs/adr/0038). `qm serve` alone hid a wait of 14 s that the window had: this goes through the
 * window, as a developer does. Set QM_CLI to the packaged qm.exe.
 */
import assert from "node:assert/strict";
import { startFakeProvider } from "../test/fake-provider.ts";
import { eventually, sandbox } from "../test/harness.ts";
import { desktopWindow } from "./bench-webview.ts";

/** Far above the half second it takes, for a busy machine; far below what it once took. */
const LIMIT_MS = 5000;
const box = sandbox();
const fake = startFakeProvider();
try {
  assert.equal((await box.run(["login", "anthropic"], "sk-ant-fake-key\n")).code, 0);
  // Its own ancestors, by name: the shell, then what started it.
  const command = "$p = Get-CimInstance Win32_Process -Filter \"ProcessId=$PID\"; (Get-CimInstance Win32_Process -Filter \"ProcessId=$($p.ParentProcessId)\").Name";
  fake.script({ chunks: [], toolUse: { id: "first", name: "shell", input: { command, summary: "Say what started this shell" } } }, { chunks: ["Done."] });
  const app = await desktopWindow(box, fake.url, false, { QM_NO_BROWSER: "1", QM_SUGGESTIONS: "0", QM_SHELL_WARMUP: "1" });
  try {
    const post = (path: string, body: object) => app.api(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const { id } = (await (await post("/api/sessions", { provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "yolo" })).json()) as { id: string };
    assert.equal((await post(`/api/sessions/${id}/messages`, { text: "go" })).status, 202);
    const find = (type: string) => (box.records()[0] as any[] | undefined)?.find((event) => event.type === type);
    await eventually("the first command's result", () => find("tool_result") !== undefined, { timeout: 60_000 });
    const took = Date.parse(find("tool_result").time) - Date.parse(find("tool_call").time);
    const parent = String(find("tool_result").message.content[0].text);
    console.log(`First command: ${took} ms, started by ${/\S+\.exe/i.exec(parent)?.[0] ?? parent}`);
    assert.match(parent, /quartermaster\.exe/i, "the app did not start the shell");
    assert(took < LIMIT_MS, `the first command waited ${took} ms`);
  } finally {
    await app.stop();
  }
} finally {
  await fake.stop();
  box.cleanup();
}
