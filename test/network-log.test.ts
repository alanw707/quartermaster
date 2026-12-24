import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { maskUrl, networkFetch, networkLogPath, type NetworkEntry } from "../src/network-log.ts";
import { loginToFakeCodex, startFakeCodex, type FakeCodex } from "./fake-codex.ts";
import { startFakeCopilot, type FakeCopilot } from "./fake-copilot.ts";
import { sandbox, serve, type Sandbox, type Served } from "./harness.ts";

/**
 * The network log: every provider call that is not a model request (logins,
 * token exchange and renewal, model listings) is a line in
 * `~/.quartermaster/network.jsonl`, with secret query values masked and no
 * header or body. Model requests stay in session records only.
 */

let box: Sandbox;
let copilot: FakeCopilot | undefined;
let codex: FakeCodex | undefined;
let core: Served | undefined;

beforeEach(() => {
  box = sandbox();
});

afterEach(async () => {
  await core?.stop();
  core = undefined;
  copilot?.chat.release();
  await copilot?.stop();
  copilot = undefined;
  await codex?.stop();
  codex = undefined;
  box.cleanup();
});

const logText = () => {
  const path = join(box.home, "network.jsonl");
  return existsSync(path) ? readFileSync(path, "utf8") : "";
};
const logged = (): NetworkEntry[] => logText().split("\n").filter(Boolean).map((line) => JSON.parse(line));
const pathOf = (entry: NetworkEntry) => new URL(entry.url).pathname;

function expectNoSecret(text: string, secrets: string[]) {
  expect(secrets.length).toBeGreaterThan(0);
  for (const secret of secrets) {
    expect(secret.length).toBeGreaterThan(5);
    expect(text).not.toContain(secret);
    // Nor its URL-encoded form, as a query value would carry it.
    expect(text).not.toContain(encodeURIComponent(secret));
  }
}

const copilotSecrets = (fake: FakeCopilot) => [fake.githubToken, fake.deviceCode, fake.userCode, ...fake.copilotTokens];
const codexSecrets = (fake: FakeCodex) => [fake.accountId, ...fake.accessTokens, ...fake.refreshTokens, ...fake.codes];

describe("qm login and qm models", () => {
  test("a Copilot login and model listing are each logged, with nothing secret in the log", async () => {
    copilot = startFakeCopilot();
    expect((await box.run(["login", "copilot"], "", copilot.env)).code).toBe(0);
    const listed = await box.run(["models", "copilot"], "", copilot.env);
    expect(listed.code).toBe(0);

    const entries = logged();
    const calls = entries.map((e) => `${e.provider} ${e.feature} ${e.method} ${pathOf(e)} ${e.status}`);
    const polls = copilot.hits("/login/oauth/access_token").length;
    expect(calls).toEqual([
      "copilot login POST /login/device/code 200",
      ...Array<string>(polls).fill("copilot login POST /login/oauth/access_token 200"),
      "copilot token exchange GET /copilot_internal/v2/token 200",
      "copilot model listing GET /models 200",
    ]);
    // One line per call the fake received, no more.
    expect(entries).toHaveLength(copilot.requests.length);
    for (const entry of entries) {
      expect(entry.url.startsWith(copilot.url)).toBe(true);
      expect(Date.parse(entry.time)).toBeGreaterThan(0);
      expect(entry.durationMs).toBeGreaterThanOrEqual(0);
      expect(entry.bytes).toBeGreaterThan(0);
      expect(entry.error).toBeUndefined();
      expect(Object.keys(entry).sort()).toEqual(["bytes", "durationMs", "feature", "method", "provider", "status", "time", "url"]);
    }
    expectNoSecret(logText(), copilotSecrets(copilot));
  });

  test("a Codex login, a token refresh and a model listing are each logged, with nothing secret in the log", async () => {
    codex = startFakeCodex();
    // The login's token is issued already expired, so the listing renews it first.
    codex.tokenLifetimeSeconds = -60;
    expect((await loginToFakeCodex(box, codex)).code).toBe(0);
    codex.tokenLifetimeSeconds = 3600;
    const listed = await box.run(["models", "codex"], "", codex.env);
    expect(listed.code).toBe(0);

    const calls = logged().map((e) => `${e.provider} ${e.feature} ${e.method} ${pathOf(e)} ${e.status}`);
    expect(calls).toEqual([
      "codex login POST /oauth/token 200",
      "codex token refresh POST /oauth/token 200",
      "codex model listing GET /codex/models 200",
    ]);
    // The listing's harmless query is kept as it was sent.
    expect(logged()[2]!.url).toBe(`${codex.url}/codex/models?client_version=0.200.0`);
    expect(codex.codes.length).toBeGreaterThan(0);
    expect(codex.refreshTokens.length).toBe(2);
    expectNoSecret(logText(), codexSecrets(codex));
  });

  test("a call that cannot connect is logged with its error and no status", async () => {
    copilot = startFakeCopilot();
    expect((await box.run(["login", "copilot"], "", copilot.env)).code).toBe(0);
    // A port nothing listens on.
    const closed = Bun.serve({ port: 0, fetch: () => new Response() });
    const port = closed.port;
    await closed.stop(true);

    const listed = await box.run(["models", "copilot"], "", { ...copilot.env, QM_COPILOT_BASE_URL: `http://127.0.0.1:${port}` });
    expect(listed.code).not.toBe(0);

    const failed = logged().at(-1)!;
    expect(failed.feature).toBe("model listing");
    expect(failed.url).toBe(`http://127.0.0.1:${port}/models`);
    expect(failed.status).toBeUndefined();
    expect(failed.bytes).toBeUndefined();
    expect(failed.error).toBeTruthy();
    expectNoSecret(logText(), copilotSecrets(copilot));
  });
});

describe("model requests", () => {
  test("stay in the session record and out of the network log; a token renewed inside a turn is logged, not recorded", async () => {
    copilot = startFakeCopilot();
    expect((await box.run(["login", "copilot"], "", copilot.env)).code).toBe(0);
    copilot.chat.script({ chunks: ["First."] }, { chunks: ["After renewal."] });

    const child = box.spawn(["run", "--provider", "copilot", "--model", "gpt-4.1"], copilot.env);
    const stdout = new Response(child.stdout).text();
    const stderr = new Response(child.stderr).text();
    child.stdin.write("first\n");
    child.stdin.flush();
    await firstTurnDone();
    const exchangesBefore = copilot.hits("/copilot_internal/v2/token").length;
    copilot.revokeTokens();
    child.stdin.write("second\n");
    child.stdin.end();
    expect(await child.exited).toBe(0);
    await Promise.all([stdout, stderr]);

    const entries = logged();
    // No chat request is in the network log.
    expect(entries.some((e) => /chat|messages|responses/.test(pathOf(e)))).toBe(false);
    // The renewal made inside the second turn is.
    expect(copilot.hits("/copilot_internal/v2/token").length).toBeGreaterThan(exchangesBefore);
    expect(entries.filter((e) => e.feature === "token exchange")).toHaveLength(copilot.hits("/copilot_internal/v2/token").length);
    // And the record holds the model requests only: three (the refused one, its resend, the first), none of them a token exchange.
    const requests = box.records()[0]!.filter((e) => e.type === "request") as any[];
    expect(requests).toHaveLength(copilot.chat.requests.length + 1);
    expect(requests.every((r) => !JSON.stringify(r).includes("copilot_internal"))).toBe(true);
    expectNoSecret(logText(), copilotSecrets(copilot));
  });
});

/** Wait until the running session has written its first turn's usage. */
async function firstTurnDone() {
  for (let i = 0; i < 500; i++) {
    const file = box.recordFiles()[0];
    if (file && readFileSync(file, "utf8").includes('"type":"turn_usage"')) return;
    await Bun.sleep(20);
  }
  throw new Error("the first turn never finished");
}

describe("qm serve", () => {
  test("GET /api/network gives the entries newest first, in pages", async () => {
    copilot = startFakeCopilot();
    codex = startFakeCodex();
    await box.run(["login", "copilot"], "", copilot.env);
    await box.run(["models", "copilot"], "", copilot.env);
    await loginToFakeCodex(box, codex);
    core = await serve(box, { ...copilot.env, ...codex.env });
    // A listing made by the core itself is logged too.
    await core.json("/api/providers/codex/models");

    const all = await core.json("/api/network");
    const written = logged();
    expect(all.next).toBeNull();
    expect(all.entries).toHaveLength(written.length);
    expect(all.entries.map((e: any) => e.id)).toEqual(written.map((_, i) => i).reverse());
    expect(all.entries.map(({ id: _, ...e }: any) => e)).toEqual([...written].reverse());
    expect(all.entries[0]).toMatchObject({ provider: "codex", feature: "model listing", method: "GET", status: 200 });

    // Two at a time, following `next`.
    const paged: any[] = [];
    let before: number | null | undefined;
    do {
      const page = await core.json(`/api/network?limit=2${before === undefined ? "" : `&before=${before}`}`);
      expect(page.entries.length).toBeLessThanOrEqual(2);
      paged.push(...page.entries);
      before = page.next;
    } while (before !== null);
    expect(paged).toEqual(all.entries);

    expect((await core.json(`/api/network?before=0`)).entries).toEqual([]);
    for (const bad of ["limit=0", "limit=1001", "limit=x", "before=-1", "before=1.5"]) {
      expect((await core.api(`/api/network?${bad}`)).status).toBe(400);
    }
    expect((await core.api("/api/network", { headers: { authorization: "Bearer wrong" } })).status).toBe(401);
    expectNoSecret(JSON.stringify(all), [...copilotSecrets(copilot), ...codexSecrets(codex)]);
  });

  test("with no calls yet the log is empty", async () => {
    core = await serve(box);
    expect(await core.json("/api/network")).toEqual({ entries: [], next: null });
  });
});

describe("the wrapper", () => {
  test("masks secret query values and drops credentials and fragments from addresses", () => {
    expect(maskUrl("https://example.test/cb?code=abc123&state=s3cr3t&code_verifier=v&client_id=app_1&scope=openid")).toBe(
      "https://example.test/cb?code=***&state=***&code_verifier=***&client_id=app_1&scope=openid",
    );
    expect(maskUrl("https://example.test/x?access_token=t&api_key=k&client_secret=s&Token=T&key=1&refresh_token=r&id_token=i")).toBe(
      "https://example.test/x?access_token=***&api_key=***&client_secret=***&Token=***&key=***&refresh_token=***&id_token=***",
    );
    expect(maskUrl("https://user:pass@example.test/p?page=2#token=frag")).toBe("https://example.test/p?page=2");
    expect(maskUrl("not an address with a token")).toBe("***");
  });

  describe("in this process", () => {
    let saved: string | undefined;
    beforeEach(() => {
      saved = process.env.QM_HOME;
      process.env.QM_HOME = box.home;
    });
    afterEach(() => {
      if (saved === undefined) delete process.env.QM_HOME;
      else process.env.QM_HOME = saved;
    });

    test("a call that times out is logged with its error, and nothing from its headers or body", async () => {
      const hanging = Bun.serve({ port: 0, fetch: () => new Promise<Response>(() => {}) });
      const port = hanging.port;
      try {
        const address = `http://127.0.0.1:${port}/token?code=hidden-code-1`;
        const call = networkFetch({ provider: "test", feature: "timeout" }, address, {
          method: "POST",
          headers: { Authorization: "Bearer hidden-bearer-2" },
          body: "refresh_token=hidden-body-3",
          signal: AbortSignal.timeout(100),
        });
        await expect(call).rejects.toThrow();
      } finally {
        await hanging.stop(true);
      }
      const [entry] = logged();
      expect(networkLogPath()).toBe(join(box.home, "network.jsonl"));
      expect(entry).toMatchObject({ provider: "test", feature: "timeout", method: "POST", url: `http://127.0.0.1:${port}/token?code=***`, error: "timed out" });
      expect(entry!.status).toBeUndefined();
      // Windows' clock moves in steps of about 16 ms, so a wait of 100 can be told as 84.
      expect(entry!.durationMs).toBeGreaterThanOrEqual(75);
      expectNoSecret(logText(), ["hidden-code-1", "hidden-bearer-2", "hidden-body-3"]);
    });

    test("the response handed back is whole: status, headers, body and address", async () => {
      const server = Bun.serve({ port: 0, fetch: () => Response.json({ ok: "yes" }, { status: 201, headers: { "x-thing": "1" } }) });
      try {
        const address = `http://127.0.0.1:${server.port}/thing`;
        const response = await networkFetch({ provider: "test", feature: "echo" }, address);
        expect(response.status).toBe(201);
        expect(response.headers.get("x-thing")).toBe("1");
        expect(response.url).toBe(address);
        expect(await response.json()).toEqual({ ok: "yes" });
        expect(logged()[0]).toMatchObject({ status: 201, bytes: JSON.stringify({ ok: "yes" }).length });
      } finally {
        await server.stop(true);
      }
    });
  });
});

describe("no other fetch", () => {
  const SRC = join(import.meta.dir, "..", "src");
  /** The only places a call may leave without the wrapper: the wrapper itself, and the model-request routing. */
  const ALLOWED: Record<string, RegExp[]> = {
    "network-log.ts": [/\bunroutedFetch\s*\(/],
    // A named pipe on this computer to the app that starts the shells, never the network.
    "shell-link.ts": [/["']node:(http|https|net|tls)["']/],
    // Where the real `fetch` beneath the routing is kept, to be handed only to the wrapper.
    "request-routing.ts": [/\bglobalThis\.fetch\b/, /\bunroutedFetch\s*\(/],
  };
  /** Ways to make a network call directly. A method named `fetch` (a server's handler) is not a call. */
  const DIRECT = [
    /(?<![\w.$])fetch\s*\((?![^)]*\)\s*\{)/,
    /\bglobalThis\.fetch\b/,
    /\bBun\.fetch\b/,
    /\bunroutedFetch\s*\(/,
    /\bnew\s+(WebSocket|XMLHttpRequest|EventSource)\b/,
    /["']node:(http|https|net|tls)["']/,
  ];

  const files = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => {
      const path = join(dir, name);
      return statSync(path).isDirectory() ? files(path) : /\.(ts|tsx)$/.test(name) ? [path] : [];
    });

  /** Code without its comments, so prose that names `fetch(` is not counted. Lines are kept in place. */
  const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, " ")).replace(/(^|\s)\/\/.*$/gm, "$1");

  function directCalls(name: string, text: string): string[] {
    const allowed = ALLOWED[name] ?? [];
    return code(text)
      .split("\n")
      .flatMap((line, i) => DIRECT.filter((p) => p.test(line) && !allowed.some((a) => a.source === p.source)).map(() => `${name}:${i + 1}: ${line.trim()}`));
  }

  test("every call in src/ that is not a model request goes through the network log's wrapper", () => {
    const found = files(SRC).flatMap((path) => directCalls(relative(SRC, path).replaceAll("\\", "/"), readFileSync(path, "utf8")));
    expect(found).toEqual([]);
  });

  test("the scan catches a direct call and passes a server's handler", () => {
    expect(directCalls("x.ts", "const r = await fetch(url, init);")).toHaveLength(1);
    expect(directCalls("x.ts", "return globalThis.fetch(url);")).toHaveLength(1);
    expect(directCalls("x.ts", "const f = unroutedFetch();")).toHaveLength(1);
    expect(directCalls("x.ts", "import { request } from \"node:https\";")).toHaveLength(1);
    expect(directCalls("x.ts", "  fetch(req) {")).toEqual([]);
    expect(directCalls("x.ts", "  async fetch(request) {")).toEqual([]);
    expect(directCalls("x.ts", "// the real `fetch(` here")).toEqual([]);
  });
});
