import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { sandbox, serve, type Sandbox, type Served } from "./harness.ts";

/**
 * What the app's composer asks of `qm serve` (milestone four, ticket 10):
 * paths in the session's folder for `@` completion, and the slash commands,
 * listed and run, over HTTP against the fake provider.
 */

const KEY = "sk-ant-test-0000-not-a-real-key";

const HANDOFF = [
  "## Goal\nRename the widget.",
  "## Done so far\nFound the widget in src/widget.ts.",
  "## Decisions made\nNone.",
  "## Files involved\nsrc/widget.ts",
  "## Next steps\nRename it.",
  "## Open questions\nNone.",
].join("\n\n");

let fake: FakeProvider;
let box: Sandbox;
let core: Served | undefined;

beforeEach(async () => {
  fake = startFakeProvider();
  box = sandbox();
  await box.run(["login", "anthropic"], KEY + "\n");
});

afterEach(async () => {
  fake.release();
  await core?.stop();
  core = undefined;
  await fake.stop();
  box.cleanup();
});

const post = (path: string, body: unknown = {}) =>
  core!.api(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

async function start(): Promise<string> {
  core ??= await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
  const response = await post("/api/sessions", { provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "ask" });
  expect(response.status).toBe(201);
  return ((await response.json()) as any).id;
}

const files = async (id: string, prefix?: string) => {
  const response = await core!.api(`/api/sessions/${id}/files${prefix === undefined ? "" : `?prefix=${encodeURIComponent(prefix)}`}`);
  expect(response.status).toBe(200);
  return ((await response.json()) as any).files as string[];
};

/** A fixture project: nested files, a `.gitignore` and a `.git` folder. */
function project(): void {
  const put = (path: string, text = "x\n") => {
    mkdirSync(join(box.work, path, ".."), { recursive: true });
    writeFileSync(join(box.work, path), text);
  };
  put(".gitignore", "node_modules/\n*.log\n/build\n");
  put("README.md");
  put("src/app.ts");
  put("src/apply.ts");
  put("src/ui/App.tsx");
  put("docs/app-notes.md");
  put("debug.log");
  put("build/out.js");
  put("node_modules/pkg/index.js");
  put(".git/HEAD", "ref: refs/heads/main\n");
}

test("@ completion: paths in the session's folder matching the prefix, best first, .gitignore and .git left out", async () => {
  project();
  const id = await start();

  // No prefix: the folder's own entries first, folders marked with `/`.
  const all = await files(id);
  expect(all.slice(0, 5)).toEqual([".gitignore", "README.md", "docs/", "src/", "docs/app-notes.md"]);
  for (const hidden of ["debug.log", "build/", "build/out.js", "node_modules/", "node_modules/pkg/index.js", ".git/", ".git/HEAD"]) {
    expect(all).not.toContain(hidden);
  }

  // A path's start first, then a name's start (shallower first), then anywhere; case ignored.
  expect(await files(id, "src/ap")).toEqual(["src/app.ts", "src/apply.ts"]);
  expect(await files(id, "APP")).toEqual(["docs/app-notes.md", "src/app.ts", "src/apply.ts", "src/ui/App.tsx"]);
  expect(await files(id, "src\\ui")).toEqual(["src/ui/", "src/ui/App.tsx"]);
  expect(await files(id, "notes")).toEqual(["docs/app-notes.md"]);
  // Nothing outside the folder: `..` is only text to match.
  expect(await files(id, "../")).toEqual([]);
  expect(await files(id, "nothing-like-it")).toEqual([]);
}, 30_000);

test("@ completion answers at most 50 paths, and only for a session this core runs", async () => {
  for (let n = 0; n < 80; n++) writeFileSync(join(box.work, `file-${String(n).padStart(2, "0")}.txt`), "x\n");
  const id = await start();
  const found = await files(id, "file-");
  expect(found).toHaveLength(50);
  expect(found[0]).toBe("file-00.txt");
  expect(found[49]).toBe("file-49.txt");

  const missing = await core!.api("/api/sessions/no-such-session/files?prefix=a");
  expect(missing.status).toBe(404);
});

test("the slash commands come from one list the core serves", async () => {
  const id = await start();
  const response = await core!.api(`/api/sessions/${id}/commands`);
  expect(response.status).toBe(200);
  const { commands } = (await response.json()) as any;
  expect(commands.map((c: any) => c.name)).toEqual(["handoff", "end", "refresh-skills", "verify", "workflow", "retro"]);
  for (const command of commands) {
    expect(typeof command.description).toBe("string");
    expect(typeof command.startsTurn).toBe("boolean");
    expect(typeof command.whileBusy).toBe("boolean");
    expect(command.run).toBeUndefined();
  }
  expect(commands.find((c: any) => c.name === "handoff")).toMatchObject({ startsTurn: true, whileBusy: false });
  expect(commands.find((c: any) => c.name === "end")).toMatchObject({ startsTurn: false, whileBusy: true });
});

test("/handoff drafts a Handoff as the Hand off route does; /end ends the session; unknown and mistimed commands are refused", async () => {
  fake.script({ chunks: ["Found ", "it."], holdLast: true, usage: { input: 1000, output: 100 } }, { chunks: [HANDOFF], usage: { input: 1200, output: 300 } });
  const id = await start();
  expect((await post(`/api/sessions/${id}/commands/nope`)).status).toBe(404);
  expect((await post(`/api/sessions/${id}/commands/handoff`, { argument: "extra" })).status).toBe(400);

  expect((await post(`/api/sessions/${id}/messages`, { text: "find the widget" })).status).toBe(202);
  // While the turn runs, /handoff waits, as Hand off does.
  const early = await post(`/api/sessions/${id}/commands/handoff`);
  expect(early.status).toBe(409);
  expect(((await early.json()) as any).error).toContain("waits until the running turn ends");
  fake.release();
  const busy = async () => ((await (await core!.api(`/api/sessions`)).json()) as any).sessions.find((s: any) => s.id === id)?.live?.busy;
  for (let i = 0; i < 1500 && (await busy()); i++) await Bun.sleep(10);

  const drafting = await post(`/api/sessions/${id}/commands/handoff`);
  expect(drafting.status).toBe(202);
  expect(await drafting.json()).toEqual({ handoff: "drafting" });
  let handoff: any;
  for (let i = 0; i < 1500 && !handoff; i++) {
    handoff = ((await (await core!.api(`/api/sessions/${id}/handoff`)).json()) as any).handoff;
    if (!handoff) await Bun.sleep(10);
  }
  expect(handoff.text).toBe(HANDOFF);
  expect(handoff.drafted).toBe("model");
  // The drafting request is the Hand off button's: the instruction as the last user message.
  expect(fake.requests).toHaveLength(2);

  // Ended in its Handoff, the session takes no more commands.
  expect((await post(`/api/sessions/${id}/commands/end`)).status).toBe(404);

  const other = await start();
  const ended = await post(`/api/sessions/${other}/commands/end`);
  expect(ended.status).toBe(200);
  expect(await ended.json()).toEqual({ id: other, reason: "user_exit" });
  expect((await core!.api(`/api/sessions/${other}/commands`)).status).toBe(404);
}, 30_000);
