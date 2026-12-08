import { createHash } from "node:crypto";
import { scriptedProvider, type ScriptedProvider } from "./fake-provider.ts";
import type { Sandbox } from "./harness.ts";

/**
 * A local fake of OpenAI's sign-in (auth.openai.com) and the Codex backend
 * (chatgpt.com/backend-api), so tests never contact OpenAI. One server plays
 * both. Its authorize page approves at once and redirects to the address it
 * was given, as the real one does once the developer has signed in, so a
 * test plays the browser by fetching it. Chat replies are scripted on
 * `fake.chat` in the responses format; a request whose access token is not
 * current, or whose account id does not match, is answered 401 first. It
 * also accepts WebSocket upgrades, only to count them: qm must never open one.
 */
export type FakeCodexRequest = { method: string; path: string; headers: Record<string, string>; body: string };

export type FakeCodex = {
  url: string;
  /** Point every address `qm` uses for OpenAI at this server, and the login's callback at a free port. */
  env: Record<string, string>;
  requests: FakeCodexRequest[];
  hits(path: string): FakeCodexRequest[];
  accountId: string;
  /** Every access token issued so far, oldest first. */
  accessTokens: string[];
  /** Every refresh token issued so far, oldest first. */
  refreshTokens: string[];
  /** Every authorization code issued so far. */
  codes: string[];
  /** Lifetime of the next access tokens; negative issues expired ones. */
  tokenLifetimeSeconds: number;
  /** When set, the authorize page sends the browser back with this error instead of a code. */
  denyWith?: string;
  /** When true, renewing with a refresh token is refused (400 invalid_grant). */
  refuseRefresh: boolean;
  /** WebSocket upgrade requests received. Must stay 0. */
  websocketUpgrades: number;
  chat: ScriptedProvider;
  /** Make every access token issued so far answer 401, as if OpenAI had revoked them early. */
  revokeTokens(): void;
  stop(): Promise<void>;
};

const CLAIM = "https://api.openai.com/auth";
/**
 * Plain base64, not the base64url a real JWT uses: Pi 0.73.1 reads the
 * account id with `atob`, which refuses `-` and `_` (see ticket 14's notes
 * for ticket 13). qm's own reader takes either.
 */
const b64url = (data: string | Buffer) => Buffer.from(data).toString("base64").replace(/=+$/, "");

export function startFakeCodex(): FakeCodex {
  const requests: FakeCodexRequest[] = [];
  const expiry = new Map<string, number>();
  const live = new Set<string>();
  const pending = new Map<string, { challenge: string; redirectUri: string; clientId: string }>();
  const chat = scriptedProvider();

  const issue = () => {
    const n = fake.accessTokens.length + 1;
    const exp = Math.floor(Date.now() / 1000) + fake.tokenLifetimeSeconds;
    const access = `${b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }))}.${b64url(
      JSON.stringify({ exp, [CLAIM]: { chatgpt_account_id: fake.accountId, chatgpt_plan_type: "plus" } }),
    )}.fakesecretsignature${n}`;
    const refresh = `rt_fakeRefreshSecret${n}`;
    fake.accessTokens.push(access);
    fake.refreshTokens.push(refresh);
    expiry.set(access, exp);
    live.add(refresh);
    return Response.json({ access_token: access, refresh_token: refresh, id_token: "fake.id.token", expires_in: fake.tokenLifetimeSeconds, token_type: "Bearer" });
  };

  const server = Bun.serve({
    port: 0,
    async fetch(request, srv) {
      const url = new URL(request.url);
      const headers = Object.fromEntries(request.headers);
      if (headers.upgrade?.toLowerCase() === "websocket") {
        fake.websocketUpgrades++;
        if (srv.upgrade(request)) return undefined;
        return new Response("upgrade failed", { status: 400 });
      }

      if (request.method === "POST" && url.pathname === "/codex/responses") {
        requests.push({ method: request.method, path: url.pathname, headers, body: "" });
        const bearer = (headers.authorization ?? "").replace(/^Bearer /, "");
        const expiresAt = expiry.get(bearer);
        if (expiresAt === undefined || expiresAt <= Date.now() / 1000 || headers["chatgpt-account-id"] !== fake.accountId) {
          return Response.json({ error: { message: "Your authentication token has expired.", code: "token_expired" } }, { status: 401 });
        }
        return (await chat.handle(request))!;
      }

      const body = await request.text();
      requests.push({ method: request.method, path: url.pathname, headers, body });

      if (request.method === "GET" && url.pathname === "/oauth/authorize") {
        const q = url.searchParams;
        const redirectUri = q.get("redirect_uri");
        if (!redirectUri || q.get("response_type") !== "code" || q.get("code_challenge_method") !== "S256" || !q.get("code_challenge") || !q.get("state")) {
          return new Response("bad authorize request", { status: 400 });
        }
        const back = new URL(redirectUri);
        back.searchParams.set("state", q.get("state")!);
        if (fake.denyWith) {
          back.searchParams.set("error", fake.denyWith);
          back.searchParams.set("error_description", "The user cancelled the sign-in.");
        } else {
          const code = `ac_fakeAuthCode${fake.codes.length + 1}`;
          fake.codes.push(code);
          pending.set(code, { challenge: q.get("code_challenge")!, redirectUri, clientId: q.get("client_id") ?? "" });
          back.searchParams.set("code", code);
        }
        return new Response(null, { status: 302, headers: { location: back.toString() } });
      }

      if (request.method === "POST" && url.pathname === "/oauth/token") {
        const form = new URLSearchParams(body);
        if (form.get("grant_type") === "authorization_code") {
          const code = form.get("code") ?? "";
          const started = pending.get(code);
          pending.delete(code);
          const verifier = form.get("code_verifier") ?? "";
          const challenge = createHash("sha256").update(verifier).digest("base64url");
          if (!started || started.challenge !== challenge || started.redirectUri !== form.get("redirect_uri") || started.clientId !== form.get("client_id")) {
            return Response.json({ error: "invalid_grant", error_description: "The authorization code is not valid." }, { status: 400 });
          }
          return issue();
        }
        if (form.get("grant_type") === "refresh_token") {
          const refresh = form.get("refresh_token") ?? "";
          if (fake.refuseRefresh || !live.has(refresh)) {
            return Response.json({ error: "invalid_grant", error_description: "The refresh token is not valid." }, { status: 400 });
          }
          // OpenAI rotates refresh tokens: the old one stops working.
          live.delete(refresh);
          return issue();
        }
        return Response.json({ error: "unsupported_grant_type" }, { status: 400 });
      }

      return new Response("not found", { status: 404 });
    },
    websocket: { message() {}, open(ws) { ws.close(); } },
  });

  const url = `http://localhost:${server.port}`;
  const fake: FakeCodex = {
    url,
    env: { QM_OPENAI_AUTH_BASE_URL: url, QM_CODEX_BASE_URL: url, QM_CODEX_CALLBACK_PORT: "0" },
    requests,
    hits: (path) => requests.filter((r) => r.path === path),
    accountId: "acct-fake-7c1d2e9b0f",
    accessTokens: [],
    refreshTokens: [],
    codes: [],
    tokenLifetimeSeconds: 3600,
    refuseRefresh: false,
    websocketUpgrades: 0,
    chat,
    revokeTokens: () => {
      for (const token of expiry.keys()) expiry.set(token, 0);
    },
    stop: () => server.stop(true),
  };
  return fake;
}

/** Reads a child's output as it arrives, so a test can wait for a line. */
export function follow(stream: ReadableStream<Uint8Array>) {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let done = false;
  const finished = (async () => {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      text += decoder.decode(chunk.value, { stream: true });
    }
    done = true;
  })();
  return {
    get text() {
      return text;
    },
    async match(pattern: RegExp, timeoutMs = 15_000): Promise<RegExpMatchArray> {
      const start = Date.now();
      for (;;) {
        const found = text.match(pattern);
        if (found) return found;
        if (done) throw new Error(`stream ended without ${pattern}:\n${text}`);
        if (Date.now() - start > timeoutMs) throw new Error(`timed out waiting for ${pattern}:\n${text}`);
        await Bun.sleep(20);
      }
    },
    finished,
  };
}

/**
 * Run `qm login codex` against the fake, playing the browser. "callback": the
 * browser follows the redirect to qm's local callback. "paste": the browser
 * cannot reach it, and the developer pastes the address it ended on.
 */
export async function loginToFakeCodex(box: Sandbox, fake: FakeCodex, how: "callback" | "paste" = "callback", env: Record<string, string> = {}) {
  const child = box.spawn(["login", "codex"], { ...fake.env, ...env });
  const out = follow(child.stdout);
  const err = follow(child.stderr);
  const [authorize] = await out.match(new RegExp(`${fake.url.replace(/[.]/g, "\\.")}/oauth/authorize\\S+`));
  // The browser signs in; the sign-in page sends it back to the redirect address.
  const signedIn = await fetch(authorize!, { redirect: "manual" });
  const back = signedIn.headers.get("location")!;
  let page: Response | undefined;
  if (how === "callback") {
    page = await fetch(back);
    child.stdin.end();
  } else {
    child.stdin.write(`${back}\n`);
    child.stdin.end();
  }
  const code = await child.exited;
  await Promise.all([out.finished, err.finished]);
  return { code, stdout: out.text, stderr: err.text, authorize: authorize!, back, page };
}
