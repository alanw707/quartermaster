import { createHash, randomBytes } from "node:crypto";
import { getCredential, removeCredential, setCredential, type Credential } from "./credentials.ts";
import { networkFetch } from "./network-log.ts";
import { CODEX } from "./providers.ts";

export { CODEX };

/**
 * OpenAI's Codex models through a ChatGPT sign-in (ADR-0007): the browser
 * login with PKCE and a local callback, renewal of the access token with the
 * refresh token, and the model table. Part of the provider gateway; nothing
 * here is ever passed to the session record, and no token is ever put in an
 * error message.
 *
 * The client id, scope and authorize parameters are the ones Pi 0.73.1's
 * Codex login uses, which are the Codex command line's own. Pi's helpers are
 * not called because they fix the addresses, and every address here must be
 * replaceable so tests never contact OpenAI.
 */

type CodexCredential = Extract<Credential, { kind: "codex" }>;

const CLIENT_ID = "app_EMoamEEZ73f0CkXaXp7hrann";
const SCOPE = "openid profile email offline_access";
/** What Pi sends, at login and (as a header) with every request. */
const ORIGINATOR = "pi";
/** The port the client id's registered redirect address names. */
const CALLBACK_PORT = 1455;
const CALLBACK_PATH = "/auth/callback";
/** Where the ChatGPT account id sits inside the access token. */
const JWT_CLAIM = "https://api.openai.com/auth";
/** Renew this long before the token's stated expiry, so one is never sent stale. */
const RENEW_MARGIN_MS = 5 * 60 * 1000;
/** How long a login waits for the browser or a pasted address. */
const LOGIN_TIMEOUT_MS = 10 * 60 * 1000;

export class CodexError extends Error {}

const NOT_LOGGED_IN = `not logged in to Codex. Run: qm login ${CODEX}`;

function authBaseUrl(): string {
  return (process.env.QM_OPENAI_AUTH_BASE_URL ?? "https://auth.openai.com").replace(/\/+$/, "");
}

/** Where Pi's Codex provider sends requests; it appends `/codex/responses`. */
export function codexBaseUrl(): string {
  return (process.env.QM_CODEX_BASE_URL ?? "https://chatgpt.com/backend-api").replace(/\/+$/, "");
}

function callbackPort(): number {
  const text = process.env.QM_CODEX_CALLBACK_PORT;
  const port = text === undefined || text === "" ? NaN : Number(text);
  return Number.isInteger(port) && port >= 0 && port < 65536 ? port : CALLBACK_PORT;
}

type Feature = "login" | "token refresh" | "model listing";

/**
 * Every call here goes through the network log's wrapper, which uses the real
 * `fetch` beneath a session's: login, token renewal and the model listing are
 * not requests to the model, so they never go into a session record.
 */
async function request(feature: Feature, url: string, init: RequestInit): Promise<Response> {
  try {
    return await networkFetch({ provider: CODEX, feature }, url, init);
  } catch (error) {
    if (init.signal?.aborted) throw error;
    throw new CodexError(`could not reach ${new URL(url).host}`);
  }
}

/** A status and the server's own short reason. Never the whole body. */
async function describe(response: Response): Promise<string> {
  let detail: unknown;
  try {
    const body = (await response.json()) as Record<string, any>;
    detail = body.error_description ?? body.error?.message ?? body.message ?? body.error;
  } catch {
    // Not JSON; the status alone has to do.
  }
  return typeof detail === "string" && detail ? `${response.status} (${detail})` : `${response.status}`;
}

const base64url = (bytes: Buffer) => bytes.toString("base64url");

/** The ChatGPT account id inside an access token, or undefined when it has none. */
function accountIdOf(accessToken: string): string | undefined {
  const payload = accessToken.split(".")[1];
  if (!payload) return undefined;
  try {
    const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as Record<string, any>;
    const id = claims?.[JWT_CLAIM]?.chatgpt_account_id;
    return typeof id === "string" && id ? id : undefined;
  } catch {
    return undefined;
  }
}

type Tokens = Omit<CodexCredential, "kind">;

/** Ask the token endpoint for tokens: by authorization code at login, by refresh token after. */
async function tokenRequest(fields: Record<string, string>, refusal: (status: string) => string, signal?: AbortSignal): Promise<Tokens & { rotated: boolean }> {
  const feature = fields.grant_type === "refresh_token" ? "token refresh" : "login";
  const response = await request(feature, `${authBaseUrl()}/oauth/token`, {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(fields),
    signal,
  });
  if (!response.ok) throw new CodexError(refusal(await describe(response)));
  let body: Record<string, unknown>;
  try {
    body = (await response.json()) as Record<string, unknown>;
  } catch {
    throw new CodexError(`unexpected response from ${new URL(response.url).host}`);
  }
  if (typeof body.access_token !== "string" || typeof body.expires_in !== "number") {
    throw new CodexError("unexpected token response from OpenAI");
  }
  const accountId = accountIdOf(body.access_token);
  if (!accountId) throw new CodexError("the token OpenAI issued names no ChatGPT account; this account cannot use Codex");
  const refresh = typeof body.refresh_token === "string" && body.refresh_token ? body.refresh_token : undefined;
  return {
    accessToken: body.access_token,
    refreshToken: refresh ?? fields.refresh_token ?? "",
    expiresAt: Date.now() + body.expires_in * 1000,
    accountId,
    rotated: Boolean(refresh),
  };
}

// ---------------------------------------------------------------- login

/** The code and state from a pasted redirect address, a `code=...` query, `code#state`, or a bare code. */
export function parsePasted(input: string): { code?: string; state?: string } {
  const value = input.trim();
  if (!value) return {};
  try {
    const url = new URL(value);
    return { code: url.searchParams.get("code") ?? undefined, state: url.searchParams.get("state") ?? undefined };
  } catch {
    // Not an address.
  }
  if (value.includes("code=")) {
    const params = new URLSearchParams(value.replace(/^\?/, ""));
    return { code: params.get("code") ?? undefined, state: params.get("state") ?? undefined };
  }
  if (value.includes("#")) {
    const [code, state] = value.split("#", 2);
    return { code, state };
  }
  return { code: value };
}

const page = (title: string, text: string) =>
  new Response(`<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head><body><h1>${title}</h1><p>${text}</p></body></html>`, {
    headers: { "Content-Type": "text/html; charset=utf-8" },
    status: title.startsWith("Signed in") ? 200 : 400,
  });

export type LoginPrompt = {
  /** The sign-in address to open in a browser. */
  url: string;
  /** Where the browser is sent back to when the sign-in is done. */
  callback: string;
  /** False when the callback port was taken, so only a pasted address can finish the login. */
  listening: boolean;
};

/**
 * Sign in with ChatGPT in the browser. `show` is called once with the address
 * to open. The login finishes when the browser returns to the local callback,
 * or when `pasted` gives the address the browser ended on (or the code alone),
 * whichever comes first. `pasted` resolves undefined when input has ended. On
 * success the login is in the credential store. Aborting `signal` (the
 * app's Cancel) stops the waiting and the callback, and rejects with its
 * reason; nothing is stored.
 */
export async function loginCodex(options: {
  show: (prompt: LoginPrompt) => void;
  pasted: (signal: AbortSignal) => Promise<string | undefined>;
  signal?: AbortSignal;
}): Promise<void> {
  options.signal?.throwIfAborted();
  const verifier = base64url(randomBytes(32));
  const challenge = base64url(createHash("sha256").update(verifier).digest());
  const state = randomBytes(16).toString("hex");

  let settle!: (result: { code: string } | { error: string }) => void;
  const fromBrowser = new Promise<{ code: string } | { error: string }>((resolve) => (settle = resolve));
  let server: ReturnType<typeof Bun.serve> | undefined;
  const port = callbackPort();
  try {
    // 127.0.0.1, as Pi and the Codex command line listen; browsers reach it as localhost.
    server = Bun.serve({
      hostname: "127.0.0.1",
      port,
      fetch(req) {
        const url = new URL(req.url);
        if (url.pathname !== CALLBACK_PATH) return new Response("not found", { status: 404 });
        if (url.searchParams.get("state") !== state) return page("Sign-in not completed", "This address is not from the sign-in qm started. Run qm login codex again.");
        const error = url.searchParams.get("error");
        if (error) {
          settle({ error: url.searchParams.get("error_description") ?? error });
          return page("Sign-in not completed", "OpenAI did not complete the sign-in. See the terminal.");
        }
        const code = url.searchParams.get("code");
        if (!code) return page("Sign-in not completed", "The address carries no authorization code.");
        settle({ code });
        return page("Signed in to Codex", "Quartermaster is signed in. You can close this window.");
      },
    });
  } catch {
    // The port is taken (another login waiting?). A pasted address still works.
    server = undefined;
  }
  const redirectUri = `http://localhost:${server?.port ?? port}${CALLBACK_PATH}`;

  const authorize = new URL(`${authBaseUrl()}/oauth/authorize`);
  authorize.searchParams.set("response_type", "code");
  authorize.searchParams.set("client_id", CLIENT_ID);
  authorize.searchParams.set("redirect_uri", redirectUri);
  authorize.searchParams.set("scope", SCOPE);
  authorize.searchParams.set("code_challenge", challenge);
  authorize.searchParams.set("code_challenge_method", "S256");
  authorize.searchParams.set("state", state);
  authorize.searchParams.set("id_token_add_organizations", "true");
  authorize.searchParams.set("codex_cli_simplified_flow", "true");
  authorize.searchParams.set("originator", ORIGINATOR);

  const stopReading = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    options.show({ url: authorize.toString(), callback: redirectUri, listening: Boolean(server) });

    const fromPaste = (async (): Promise<{ code: string } | { error: string } | undefined> => {
      while (true) {
        const line = await options.pasted(stopReading.signal);
        if (line === undefined) return undefined;
        const parsed = parsePasted(line);
        if (!parsed.code) continue;
        if (parsed.state && parsed.state !== state) {
          return { error: "the pasted address is not from the sign-in this login started. Run qm login codex again." };
        }
        return { code: parsed.code };
      }
    })();
    const timeout = new Promise<{ error: string }>((resolve) => {
      timer = setTimeout(() => resolve({ error: "the sign-in was not completed within 10 minutes. Run qm login codex again." }), LOGIN_TIMEOUT_MS);
    });
    // Input that ends without a code leaves the browser to finish it, if it can.
    const pastedOrWait = fromPaste.then((result) =>
      result ?? (server ? new Promise<never>(() => {}) : { error: "no sign-in address was pasted, and the callback port was taken" }),
    );
    const cancelled = new Promise<never>((_, reject) => {
      const signal = options.signal;
      if (!signal) return;
      if (signal.aborted) reject(signal.reason);
      signal.addEventListener("abort", () => reject(signal.reason), { once: true, signal: stopReading.signal });
    });
    const result = await Promise.race([fromBrowser, pastedOrWait, timeout, cancelled]);
    if ("error" in result) throw new CodexError(result.error.startsWith("the ") ? result.error : `the sign-in failed: ${result.error}`);

    const tokens = await tokenRequest(
      { grant_type: "authorization_code", client_id: CLIENT_ID, code: result.code, code_verifier: verifier, redirect_uri: redirectUri },
      (status) => `OpenAI refused the sign-in: ${status}`,
      options.signal,
    );
    options.signal?.throwIfAborted();
    const { rotated: _, ...stored } = tokens;
    if (!stored.refreshToken) throw new CodexError("OpenAI issued no refresh token, so the login could not be kept");
    setCredential(CODEX, { kind: "codex", ...stored });
  } finally {
    clearTimeout(timer);
    stopReading.abort();
    // Not forced, so the browser still gets its page before qm exits; a
    // connection the browser keeps open is not waited for long.
    if (server) await Promise.race([server.stop(), Bun.sleep(1000)]);
  }
}

/** Remove the Codex login from this machine. False when there was none. */
export function logoutCodex(): boolean {
  return removeCredential(CODEX);
}

// ---------------------------------------------------------------- access

export type CodexAccess = {
  /** The access token, for `Authorization: Bearer`. Never print or record it. */
  token: string;
  /** The ChatGPT account id Pi sends as `chatgpt-account-id`. Never print or record it. */
  accountId: string;
};

/**
 * An access token that is good now. One near its expiry is renewed with the
 * refresh token and saved, without asking the developer. Call this before
 * every request, not once per session.
 */
export async function codexAccess(options: { forceRenew?: boolean; signal?: AbortSignal } = {}): Promise<CodexAccess> {
  let credential = getCredential(CODEX);
  if (credential?.kind !== "codex") throw new CodexError(NOT_LOGGED_IN);
  if (options.forceRenew || Date.now() >= credential.expiresAt - RENEW_MARGIN_MS) {
    const { rotated: _, ...renewed } = await tokenRequest(
      { grant_type: "refresh_token", refresh_token: credential.refreshToken, client_id: CLIENT_ID },
      (status) =>
        status.startsWith("400") || status.startsWith("401")
          ? `OpenAI no longer accepts the stored Codex login (${status}). Run: qm login ${CODEX}`
          : `OpenAI refused to renew the Codex access token: ${status}`,
      options.signal,
    );
    credential = { kind: "codex", ...renewed };
    setCredential(CODEX, credential);
  }
  return { token: credential.accessToken, accountId: credential.accountId };
}

/** The stored login's secrets, for keeping them out of the record. Empty when not logged in. */
export function codexSecrets(): string[] {
  const credential = getCredential(CODEX);
  return credential?.kind === "codex" ? [credential.accessToken, credential.refreshToken, credential.accountId] : [];
}

// ---------------------------------------------------------------- models

/**
 * The client version qm gives the model listing. The backend lists each model
 * only to clients at or above its `minimal_client_version`: on 2026-12-08,
 * 0.99.0 got one hidden model, 0.150.0 five, 0.199.0 and up all twelve.
 * Raise it if newer models stop appearing.
 */
const LISTING_CLIENT_VERSION = "0.200.0";

/** `maxContextWindow`: the listing's `max_context_window`, the ceiling the backend enforces (ADR-0011); null when not listed. */
export type CodexModel = { id: string; name: string; contextWindow: number | null; maxContextWindow?: number | null; acceptsImages?: boolean; hidden: boolean };

type ListingEntry = { slug?: unknown; display_name?: unknown; visibility?: unknown; context_window?: unknown; max_context_window?: unknown; input_modalities?: unknown };

/**
 * The models the Codex backend offers this account, in its priority order,
 * hidden ones included and marked. Read through the network log, outside any
 * session's routing, so the call never enters a record. A refused access token is renewed once.
 */
export async function listCodexModels(options: { signal?: AbortSignal } = {}): Promise<CodexModel[]> {
  const url = `${codexBaseUrl()}/codex/models?client_version=${LISTING_CLIENT_VERSION}`;
  const get = async (access: CodexAccess) =>
    request("model listing", url, {
      headers: { Accept: "application/json", Authorization: `Bearer ${access.token}`, "chatgpt-account-id": access.accountId, originator: ORIGINATOR },
      signal: options.signal,
    });
  let response = await get(await codexAccess(options));
  if (response.status === 401) response = await get(await codexAccess({ ...options, forceRenew: true }));
  if (!response.ok) throw new CodexError(`the Codex model listing answered ${response.status} ${response.statusText}`.trimEnd());
  const body = (await response.json()) as { models?: unknown };
  if (!Array.isArray(body.models)) throw new CodexError("the Codex model listing did not hold a list of models");
  return (body.models as ListingEntry[]).flatMap((entry) => {
    if (typeof entry.slug !== "string") return [];
    const window = entry.context_window;
    const max = entry.max_context_window;
    return [{
      id: entry.slug,
      name: typeof entry.display_name === "string" ? entry.display_name : entry.slug,
      contextWindow: typeof window === "number" && window > 0 ? window : null,
      maxContextWindow: typeof max === "number" && max > 0 ? max : null,
      ...(Array.isArray(entry.input_modalities) && entry.input_modalities.length
        ? { acceptsImages: entry.input_modalities.includes("image") } : {}),
      hidden: entry.visibility === "hide",
    }];
  });
}

/** The model table as plain text, one model per line. */
export function formatCodexModels(models: CodexModel[]): string {
  const rows = [["model", "context"], ...models.map((m) => [m.id, m.contextWindow === null ? "?" : String(m.contextWindow)])];
  const widths = rows[0]!.map((_, column) => Math.max(...rows.map((row) => row[column]!.length)));
  return rows.map((row) => row.map((text, column) => text.padEnd(widths[column]!)).join("  ").trimEnd()).join("\n");
}
