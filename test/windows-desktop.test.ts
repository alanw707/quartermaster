import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RunnerEvent as SessionEvent } from "../src/events.ts";
import type { RunnerContext } from "../src/runner-contract.ts";
import { decide } from "../src/permissions.ts";
import { desktopForSession } from "../src/runner-desktop.ts";
import { loadSettings } from "../src/settings.ts";
import { familySpecs, restoredTools, sentTools } from "../src/tools/registry.ts";
import { MAX_IMAGE_BYTES, WINDOWS_DESKTOP, parseDesktopAction, windowsDesktopTool, type DesktopAction, type DesktopImage } from "../src/tools/windows-desktop.ts";

const shot = { action: "screenshot" } as const;
const click = { action: "click", x: 5, y: 2, width: 6, height: 3 } as const;
const press = { action: "keypress", key: "ArrowDown" } as const;
const image = { jpeg: Uint8Array.of(255, 216, 255, 217), width: 6, height: 3 };

let root: string;
let savedHome: string | undefined;
beforeEach(() => {
  savedHome = process.env.QM_HOME;
  root = mkdtempSync(join(tmpdir(), "qm-desktop-"));
  process.env.QM_HOME = join(root, "user");
  mkdirSync(process.env.QM_HOME);
  mkdirSync(join(root, ".quartermaster"));
});
afterEach(() => {
  if (savedHome === undefined) delete process.env.QM_HOME;
  else process.env.QM_HOME = savedHome;
  rmSync(root, { recursive: true, force: true });
});
const user = (control: boolean) => writeFileSync(join(process.env.QM_HOME!, "config.json"), JSON.stringify({ desktop: { control } }));

test("desktop input has strict per-action validation before any prompt", async () => {
  for (const action of [shot, click, press]) expect(parseDesktopAction(action)).toEqual(action);
  const tool = windowsDesktopTool({ unavailable: () => undefined, approve: async () => { throw Error("prompted"); }, run: async () => { throw Error("ran"); } });
  for (const invalid of [null, [], {}, { ...shot, x: 0 }, { action: "script", script: "whoami" }, { ...click, x: 6 },
    { ...click, x: "5" }, { ...click, y: -1 }, { ...click, y: 1.25 }, { ...click, x: NaN }, { ...click, width: 0 },
    { ...click, height: 8193 }, { ...click, width: 8192, height: 8192 }, { ...click, key: "Tab" },
    { ...press, key: "Alt+Tab" }, { ...press, key: "constructor" }, { ...press, repeat: 2 }]) {
    await expect(tool.execute("invalid", invalid as never)).rejects.toThrow(/Expected desktop action|Use screenshot/);
  }
});

function session(reply?: (description: string, signal?: AbortSignal) => string | undefined, over: Record<string, unknown> = {}, platform: NodeJS.Platform = "win32") {
  const events: SessionEvent[] = [];
  const recorded: unknown[] = [];
  const runs: DesktopAction[] = [];
  const host = {
    decideGated: decide,
    permissionLevel: "yolo",
    rules: { match: () => { throw Error("must not consult reusable approvals"); } },
    options: { readAnswer: () => { throw Error("must not use generic reader"); }, ...(reply ? {
      readDesktopAnswer: async (signal?: AbortSignal) => reply(prompt(), signal),
    } : {}) },
    settings: loadSettings(root),
    emit: (event: SessionEvent) => events.push(event),
    record: { append: (type: string, data: unknown) => recorded.push({ type, data }) },
    ...over,
  } as unknown as RunnerContext;
  const prompt = () => {
    const event = events.findLast(event => event.type === "permission_asked" && event.once);
    return event?.type === "permission_asked" ? event.description : "";
  };
  const { tool, enabled } = desktopForSession(host, async action => {
    runs.push(action);
    return action.action === "screenshot" ? image : undefined;
  }, platform, 0);
  return { tool, enabled, runs, events, prompt, recorded };
}
const code = (text: string) => /Type (yes [0-9a-f]{8}) within/.exec(text)?.[1];

test("image content, click and keypress each need an exact fresh approval at yolo", async () => {
  user(true);
  const s = session(code);
  expect(s.enabled()).toBe(true);
  const result = await s.tool.execute("capture", shot);
  expect(result.content).toEqual([
    { type: "text", text: expect.stringContaining("6 × 3 physical pixels") },
    { type: "image", mimeType: "image/jpeg", data: "/9j/2Q==" },
  ]);
  expect(s.prompt()).toContain("sent to model providers and saved");
  await s.tool.execute("left-click", click);
  expect(s.prompt()).toContain("one left click at physical pixel (5, 2) on the 6×3 primary display");
  await s.tool.execute("one-key", press);
  expect(s.prompt()).toContain("ArrowDown once (no modifiers)");
  expect(s.runs).toEqual([shot, click, press]);
  expect(s.recorded).toHaveLength(3);
  expect(s.recorded[0]).toMatchObject({ type: "permission", data: { toolCallId: "capture", name: WINDOWS_DESKTOP, by: "user", how: "asked" } });
});

test("ordinary yes, always, stale codes, EOF and abort cannot reach the backend", async () => {
  user(true);
  for (const reply of ["yes", "always", undefined]) {
    const s = session(() => reply);
    await expect(s.tool.execute("denied", shot)).rejects.toThrow("not approved");
    expect(s.runs).toEqual([]);
  }
  let past: string | undefined;
  const s = session(text => past ?? (past = code(text)));
  await s.tool.execute("one", shot);
  await expect(s.tool.execute("two", click)).rejects.toThrow("not approved");
  expect(s.runs).toEqual([shot]);
  const abort = new AbortController();
  const interrupted = session(text => { abort.abort(); return code(text); });
  await expect(interrupted.tool.execute("stop", press, abort.signal)).rejects.toThrow();
  expect(interrupted.runs).toEqual([]);
});

test("default off, user-only, and unavailable with no trusted terminal, bots, workers or non-Windows", async () => {
  expect(session(code).enabled()).toBe(false);
  writeFileSync(join(root, ".quartermaster", "config.json"), JSON.stringify({ desktop: { control: true } }));
  expect(loadSettings(root).notices.join(" ")).toContain("Ignored project desktop.control");
  expect(session(code).enabled()).toBe(false);
  user(true);
  for (const s of [session(), session(code, { bot: {} }), session(code, { access: "write" }),
    session(code, { options: { readDesktopAnswer: () => { throw Error("prompted"); }, startedFrom: { kind: "brief" } } }),
    session(code, {}, "linux")]) {
    expect(s.enabled()).toBe(false);
    await expect(s.tool.execute("blocked", shot)).rejects.toThrow(/interactive local|only on Windows/);
    expect(s.events).toEqual([]);
    expect(s.runs).toEqual([]);
  }
});

test("disabling after approval or continuing an opted-out session refuses desktop only", async () => {
  user(true);
  const s = session(text => { user(false); return code(text); });
  await expect(s.tool.execute("race", click)).rejects.toThrow("disabled");
  expect(s.runs).toEqual([]);
  const other = { ...s.tool, name: "other", execute: async () => ({ content: [], details: {} }) };
  const specs = [
    ...familySpecs("builtin", [other], tool => tool),
    ...familySpecs("windows_desktop", [s.tool], tool => tool, { enabled: s.enabled }),
  ];
  expect(sentTools(specs).map(tool => tool.name)).toEqual(["other"]);
  const restored = restoredTools([other, s.tool], specs, name => { throw Error(name); });
  await expect(restored[0]!.execute("unrelated", {})).resolves.toEqual({ content: [], details: {} });
  await expect(restored[1]!.execute("old", shot)).rejects.toThrow("disabled");
});

test("rejects missing or oversized screenshot results", async () => {
  const run = async (image: DesktopImage | undefined) => {
    const tool = windowsDesktopTool({ unavailable: () => undefined, approve: async () => true, run: async () => image });
    await expect(tool.execute("shot", shot)).rejects.toThrow("Invalid or oversized");
  };
  await run(undefined);
  await run({ ...image, jpeg: new Uint8Array(MAX_IMAGE_BYTES + 1) });
  await run({ ...image, height: 0 });
});
