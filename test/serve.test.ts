import { afterEach, beforeEach, expect, test } from "bun:test";
import { request } from "node:http";
import { sandbox, serve, type Sandbox, type Served } from "./harness.ts";

/**
 * `qm serve`, driven through its HTTP boundary as the app drives it
 * (ADR-0009, ADR-0010). The core starts from source, or from the executable
 * under QM_CLI, with a known token and a throwaway home.
 */

let box: Sandbox;
let core: Served | undefined;

beforeEach(() => {
  box = sandbox();
});

afterEach(async () => {
  await core?.stop();
  core = undefined;
  box.cleanup();
});

/** A raw request, so the `Host` header can be anything (fetch sets its own). */
function rawGet(url: string, headers: Record<string, string>): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = request(url, { method: "GET", headers }, (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    req.on("error", reject);
    req.end();
  });
}

test("qm serve listens on 127.0.0.1 and prints its address, with the token only in the page address's fragment", async () => {
  core = await serve(box);

  expect(core.address).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
  expect(core.open).toBe(`${core.address}/#token=${core.token}`);
  const page = await fetch(core.address + "/");
  expect(page.status).toBe(200);
  expect(page.headers.get("content-type")).toContain("text/html");
});

test("API requests without the token, or with a wrong one, are refused with 401", async () => {
  core = await serve(box);

  expect((await fetch(core.address + "/api/sessions")).status).toBe(401);
  expect((await core.api("/api/sessions", { headers: { authorization: "Bearer not-the-token" } })).status).toBe(401);
  expect((await core.api("/api/sessions", { headers: { authorization: core.token } })).status).toBe(401);
  expect((await core.api("/api/sessions")).status).toBe(200);
});

test("requests with a foreign Origin or a foreign Host are refused with 403, the page's files included", async () => {
  core = await serve(box);

  expect((await core.api("/api/sessions", { headers: { origin: "http://evil.example" } })).status).toBe(403);
  expect((await core.api("/api/sessions", { headers: { origin: core.address } })).status).toBe(200);
  const port = new URL(core.address).port;
  const auth = { authorization: `Bearer ${core.token}` };
  expect(await rawGet(core.address + "/api/sessions", { ...auth, host: `evil.example:${port}` })).toBe(403);
  expect(await rawGet(core.address + "/api/sessions", { ...auth, host: `localhost:${port}` })).toBe(403);
  expect(await rawGet(core.address + "/", { host: `evil.example:${port}` })).toBe(403);
  expect(await rawGet(core.address + "/api/sessions", { ...auth, host: `127.0.0.1:${port}` })).toBe(200);
});

test("qm serve ends when its stdin closes, having logged nothing with the token in it", async () => {
  core = await serve(box);
  // A failing request, so there is something to log.
  await core.api("/api/sessions/no-such-session");
  const { child, token } = core;
  const code = await core.stop();
  core = undefined;
  expect(code).toBe(0);
  // stdout carries only the address line, the one place the token is given.
  const logged = await new Response(child.stderr).text();
  expect(logged).not.toContain(token);
  expect(box.recordFiles()).toEqual([]);
});

test("qm help lists qm serve", async () => {
  const help = await box.run(["help"]);
  expect(help.stdout).toContain("qm serve");
});
