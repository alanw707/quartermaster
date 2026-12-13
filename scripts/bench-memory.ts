/**
 * bun scripts/bench-memory.ts. Local recipe lookup and rediscovery, no account.
 * The same deterministic reader chooses the next tool from the delivered evidence.
 * This measures the opportunity to skip file reads, not a model's choice to use it.
 */
import assert from "node:assert/strict";
import { mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { localDay } from "../src/memory/files.ts";
import { SessionMemory } from "../src/memory/session.ts";
import { sha256 } from "../src/requests.ts";
import { scriptedProvider, type Script } from "../test/fake-provider.ts";
import { sandbox } from "../test/harness.ts";

const id = "field-kit-123abc";
const recipe = (command: string) => "Verification command = " + command + "\n";
const old = recipe("bun run check-kit");
const current = recipe("bun run validate-kit");
const memory = (state: "current" | "stale" | "unapproved" | "retired") => [
  "---", "description: Field kit verification recipe", "type: project",
  ...(state === "unapproved" ? [] : ["approved: " + localDay()]),
  ...(state === "retired" ? ["retired: true"] : []),
  "files: " + JSON.stringify({ "verify.txt": sha256(state === "stale" ? old : current) }),
  "---", state === "stale" ? old : current,
].join("\n");

function measured<T>(run: () => T): [T, number] {
  const start = performance.now();
  const answer = run();
  return [answer, Number((performance.now() - start).toFixed(3))];
}

function lookup(count: number) {
  const box = sandbox();
  try {
    const folder = join(box.work, ".quartermaster", "memory");
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(box.work, "verify.txt"), current);
    writeFileSync(join(folder, id + ".md"), memory("current"));
    for (let i = 1; i < count; i++) {
      writeFileSync(join(folder, "other-" + i + ".md"), "---\ndescription: Sample " + i + "\ntype: project\n---\nUnrelated text.\n");
    }
    const [session, indexMs] = measured(() => new SessionMemory({ cwd: box.work, home: box.home, recall: true, recallCount: 3 }));
    assert.equal(session.notices.length, 0);
    const storage = () => readdirSync(box.home).filter((name) => name.startsWith("index.db"))
      .reduce((sum, name) => sum + statSync(join(box.home, name)).size, 0);
    const indexBytes = storage();
    const times = { search: [] as number[], get: [] as number[] };
    // Discard the first pair so that startup and warm reads are measured separately.
    for (let i = 0; i < 11; i++) {
      const [matches, searchMs] = measured(() => session.search("field kit verification"));
      assert.equal(matches[0]?.id, id);
      const [found, getMs] = measured(() => session.get(id));
      assert(found && "doc" in found && found.doc.body === current.trim());
      if (i) {
        times.search.push(searchMs);
        times.get.push(getMs);
      }
    }
    writeFileSync(join(box.work, "verify.txt"), old);
    const [result, invalidationMs] = measured(() => session.get(id));
    assert(result && "doc" in result && result.marks?.includes("may be stale"));
    console.log(JSON.stringify({ count, indexMs, indexBytes, afterBytes: storage(), times, invalidationMs }));
  } finally {
    box.cleanup();
  }
}

const read = (path: string): Script => ({ chunks: [], toolUse: { name: "read", input: { path } } });
function reply(system: string, result: string | undefined): Script {
  if (result === undefined) {
    const line = system.split("\n").find((line) => line.startsWith("- " + id + " "));
    if (line && !/may be stale|unapproved|in conflict/.test(line)) return { chunks: [], toolUse: { name: "memory_get", input: { id } } };
    return read("README.md");
  }
  if (/may be stale|unapproved|in conflict/.test(result)) return read("README.md");
  const next = result.match(/See (guide\.md|verify\.txt)/)?.[1];
  if (next) return read(next);
  return { chunks: [result.match(/Verification command = ([a-z -]+)/)?.[1] ?? "unknown"] };
}

async function run(state: "none" | Parameters<typeof memory>[0]) {
  const box = sandbox();
  const provider = scriptedProvider();
  const server = Bun.serve({
    port: 0, hostname: "127.0.0.1",
    async fetch(request) {
      const body = await request.clone().json() as { system: { text: string }[]; messages: { content: unknown }[] };
      const latest = provider.requests.length ? JSON.stringify(body.messages.at(-1)?.content) : undefined;
      provider.script(provider.requests.length > 5 ? { chunks: ["limit"] } : reply(body.system.map((s) => s.text).join("\n"), latest));
      return (await provider.handle(request)) ?? new Response("missing", { status: 404 });
    },
  });
  try {
    const folder = join(box.work, ".quartermaster", "memory");
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(box.work, "README.md"), "See guide.md\n");
    writeFileSync(join(box.work, "guide.md"), "See verify.txt\n");
    writeFileSync(join(box.work, "verify.txt"), current);
    if (state !== "none") writeFileSync(join(folder, id + ".md"), memory(state));
    const login = await box.run(["login", "anthropic"], "sk-ant-test-0000-not-a-real-key\n");
    assert.equal(login.code, 0);
    const { code, stdout, stderr } = await box.run(["run", "--provider", "anthropic", "--model", "claude-sonnet-4-5"],
      "Which command verifies the field kit?\n", { QM_ANTHROPIC_BASE_URL: server.url.origin, QM_MAX_RETRIES: "0" });
    assert.equal(code, 0, stderr);
    assert(stdout.includes("bun run validate-kit"), stdout);
    const tools = box.records().flat().filter((event) => event.type === "tool_call").map((event) => event.name);
    assert.deepEqual(tools, state === "current" ? ["memory_get"] : ["read", "read", "read"]);
    console.log(JSON.stringify({ state, tools, requests: provider.requests.length,
      requestBytes: provider.requests.reduce((n, r) => n + r.bytes.byteLength, 0) }));
  } finally {
    await server.stop(true);
    box.cleanup();
  }
}

for (const count of [1, 100, 1000]) lookup(count);
for (const state of ["none", "current", "stale", "unapproved", "retired"] as const) await run(state);
