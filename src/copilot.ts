import { getCredential, removeCredential, setCredential, type Credential } from "./credentials.ts";
import { networkFetch } from "./network-log.ts";

/**
 * GitHub Copilot through the endpoint route (ADR-0004): device-flow login,
 * exchange of the GitHub login for a short-lived Copilot token, and Copilot's
 * model listing. Part of the provider gateway; nothing here is ever passed to
 * the session record, and no token is ever put in an error message.
 *
 * The endpoints, client id and headers are the ones Pi's own Copilot login
 * uses. Pi's helpers are not called because they fix the addresses, and every
 * address here must be replaceable so tests never contact GitHub.
 */
export const COPILOT = "copilot";

type CopilotCredential = Extract<Credential, { kind: "copilot" }>;

const CLIENT_ID = "Iv1.b507a08c87ecfe98";
const USER_AGENT = "GitHubCopilotChat/0.35.0";

/** Headers the Copilot API expects on every request, beside the bearer token. */
export const COPILOT_HEADERS: Record<string, string> = {
  "User-Agent": USER_AGENT,
  "Editor-Version": "vscode/1.107.0",
  "Editor-Plugin-Version": "copilot-chat/0.35.0",
  "Copilot-Integration-Id": "vscode-chat",
};

/** Renew this long before the token's stated expiry, so one is never sent stale. */
const RENEW_MARGIN_MS = 5 * 60 * 1000;

export class CopilotError extends Error {}

const NOT_LOGGED_IN = `not logged in to Copilot. Run: qm login ${COPILOT}`;

function githubUrl(domain: string | undefined): string {
  return process.env.QM_GITHUB_BASE_URL ?? `https://${domain ?? "github.com"}`;
}

function githubApiUrl(domain: string | undefined): string {
  return process.env.QM_GITHUB_API_BASE_URL ?? `https://api.${domain ?? "github.com"}`;
}

/** A status and the server's own short reason. Never the whole body. */
async function describe(response: Response): Promise<string> {
  let detail: unknown;
  try {
    const body = (await response.json()) as Record<string, unknown>;
    detail = body.message ?? body.error_description ?? body.error;
  } catch {
    // Not JSON; the status alone has to do.
  }
  return typeof detail === "string" && detail ? `${response.status} (${detail})` : `${response.status}`;
}

type Feature = "login" | "token exchange" | "model listing";

/**
 * Every call here goes through the network log's wrapper, which uses the real
 * `fetch` beneath a session's: login, token exchange and model listing are not
 * requests to the model, so they never go into a session record, even when
 * (as in tests) they share its host.
 */
async function request(feature: Feature, url: string, init: RequestInit): Promise<Response> {
  try {
    return await networkFetch({ provider: COPILOT, feature }, url, init);
  } catch (error) {
    if (init.signal?.aborted) throw error;
    throw new CopilotError(`could not reach ${new URL(url).host}`);
  }
}

async function json(response: Response): Promise<Record<string, unknown>> {
  try {
    const body: unknown = await response.json();
    if (body && typeof body === "object") return body as Record<string, unknown>;
  } catch {
    // Fall through to the error below.
  }
  throw new CopilotError(`unexpected response from ${new URL(response.url).host}`);
}

function postForm(url: string, fields: Record<string, string>, signal?: AbortSignal): Promise<Response> {
  return request("login", url, {
    signal,
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/x-www-form-urlencoded",
      "User-Agent": USER_AGENT,
    },
    body: new URLSearchParams(fields),
  });
}

/** Token format: tid=...;exp=...;proxy-ep=proxy.individual.githubcopilot.com;... */
function baseUrlFromToken(token: string): string | undefined {
  const host = token.match(/proxy-ep=([^;]+)/)?.[1];
  return host ? `https://${host.replace(/^proxy\./, "api.")}` : undefined;
}

type Exchanged = Pick<CopilotCredential, "copilotToken" | "copilotTokenExpiresAt" | "apiBaseUrl">;

/** Swap the long-lived GitHub login for a short-lived Copilot token. */
async function exchange(githubToken: string, domain: string | undefined, signal?: AbortSignal): Promise<Exchanged> {
  const response = await request("token exchange", `${githubApiUrl(domain)}/copilot_internal/v2/token`, {
    headers: { Accept: "application/json", Authorization: `Bearer ${githubToken}`, ...COPILOT_HEADERS },
    signal,
  });
  if (response.status === 401) {
    throw new CopilotError(`GitHub no longer accepts the stored Copilot login. Run: qm login ${COPILOT}`);
  }
  if (!response.ok) {
    throw new CopilotError(`GitHub refused to issue a Copilot token: ${await describe(response)}. Check that this account has Copilot.`);
  }
  const body = await json(response);
  if (typeof body.token !== "string" || typeof body.expires_at !== "number") {
    throw new CopilotError("unexpected Copilot token response");
  }
  const endpoints = body.endpoints as { api?: unknown } | undefined;
  const apiBaseUrl =
    (typeof endpoints?.api === "string" ? endpoints.api : undefined) ??
    baseUrlFromToken(body.token) ??
    (domain ? `https://copilot-api.${domain}` : "https://api.individual.githubcopilot.com");
  return { copilotToken: body.token, copilotTokenExpiresAt: body.expires_at * 1000, apiBaseUrl };
}

/** Wait `ms`, or reject with the signal's reason as soon as it aborts. */
function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (!signal) return Bun.sleep(ms);
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const stop = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", stop);
      resolve();
    }, ms);
    signal.addEventListener("abort", stop, { once: true });
  });
}

export type DeviceCodePrompt = { userCode: string; verificationUri: string };

/**
 * Log in with a device code. `show` is called once with the code to enter and
 * the address to enter it at; the promise settles when GitHub approves or
 * refuses. On success the login is in the credential store. Aborting
 * `signal` (the app's Cancel) stops the waiting and rejects with its reason;
 * nothing is stored.
 */
export async function loginCopilot(options: {
  /** A GitHub Enterprise domain such as company.ghe.com; github.com when absent. */
  enterpriseDomain?: string;
  show: (prompt: DeviceCodePrompt) => void;
  signal?: AbortSignal;
}): Promise<void> {
  const domain = options.enterpriseDomain;
  const signal = options.signal;
  const started = await postForm(`${githubUrl(domain)}/login/device/code`, { client_id: CLIENT_ID, scope: "read:user" }, signal);
  if (!started.ok) throw new CopilotError(`GitHub refused to start the login: ${await describe(started)}`);
  const device = await json(started);
  if (typeof device.device_code !== "string" || typeof device.user_code !== "string" || typeof device.verification_uri !== "string") {
    throw new CopilotError("unexpected device code response");
  }
  options.show({ userCode: device.user_code, verificationUri: device.verification_uri });

  const positive = (value: unknown, fallback: number) => (typeof value === "number" && value > 0 ? value : fallback);
  let intervalMs = positive(device.interval, 5) * 1000;
  const deadline = Date.now() + positive(device.expires_in, 900) * 1000;
  let githubToken: string | undefined;
  while (!githubToken) {
    // A little over the stated interval, so clock jitter does not earn a slow_down.
    await abortableSleep(Math.ceil(intervalMs * 1.2), signal);
    if (Date.now() > deadline) throw new CopilotError("the device code expired before it was approved. Run the login again.");
    const polled = await postForm(`${githubUrl(domain)}/login/oauth/access_token`, {
      client_id: CLIENT_ID,
      device_code: device.device_code,
      grant_type: "urn:ietf:params:oauth:grant-type:device_code",
    }, signal);
    if (!polled.ok) throw new CopilotError(`GitHub refused the login: ${await describe(polled)}`);
    const body = await json(polled);
    if (typeof body.access_token === "string") {
      githubToken = body.access_token;
    } else if (body.error === "slow_down") {
      intervalMs = typeof body.interval === "number" && body.interval > 0 ? body.interval * 1000 : intervalMs + 5000;
    } else if (body.error !== "authorization_pending") {
      const description = typeof body.error_description === "string" ? `: ${body.error_description}` : "";
      throw new CopilotError(`the login was not approved (${String(body.error)}${description})`);
    }
  }

  // Exchanging now proves the account has Copilot before anything is stored.
  const exchanged = await exchange(githubToken, domain, signal);
  signal?.throwIfAborted();
  setCredential(COPILOT, { kind: "copilot", githubToken, ...exchanged, ...(domain ? { enterpriseDomain: domain } : {}) });
}

/** Remove the Copilot login from this machine. False when there was none. */
export function logoutCopilot(): boolean {
  return removeCredential(COPILOT);
}

export function isLoggedInToCopilot(): boolean {
  return getCredential(COPILOT)?.kind === "copilot";
}

export type CopilotAccess = {
  /** The short-lived token, for `Authorization: Bearer`. Never print or record it. */
  token: string;
  /** Where the Copilot API lives for this account (`/models`, `/chat/completions`). */
  baseUrl: string;
};

/**
 * A Copilot token that is good now, and the API address to use it at. An
 * expired token is renewed from the stored GitHub login and saved, without
 * asking the developer. Call this before every request, not once per session:
 * tokens last about half an hour.
 */
export async function copilotAccess(options: { forceRenew?: boolean; signal?: AbortSignal } = {}): Promise<CopilotAccess> {
  let credential = getCredential(COPILOT);
  if (credential?.kind !== "copilot") throw new CopilotError(NOT_LOGGED_IN);
  if (options.forceRenew || Date.now() >= credential.copilotTokenExpiresAt - RENEW_MARGIN_MS) {
    credential = { ...credential, ...(await exchange(credential.githubToken, credential.enterpriseDomain, options.signal)) };
    setCredential(COPILOT, credential);
  }
  return { token: credential.copilotToken, baseUrl: process.env.QM_COPILOT_BASE_URL ?? credential.apiBaseUrl };
}

export type CopilotModel = {
  id: string;
  name: string;
  /** Limits in tokens as Copilot reports them; undefined when it reports none. */
  contextWindow?: number;
  maxPromptTokens?: number;
  maxOutputTokens?: number;
  /** The account's advertised vision capability; undefined when the listing omits it. */
  acceptsImages?: boolean;
  /** The account's policy for the model ("enabled", "disabled"); undefined when Copilot states none. A disabled model is enabled in the account's Copilot settings. */
  policy?: string;
  /** `supported_endpoints` as Copilot lists them (`/chat/completions`, `/v1/messages`, `/responses`, `ws:/responses`); undefined when it names none. */
  endpoints?: string[];
  /** Whether the model reasons (`reasoning_effort`, `adaptive_thinking` or a thinking budget); undefined when the listing says nothing. */
  reasoning?: boolean;
  /** Efforts explicitly advertised by Copilot. */
  reasoningEfforts?: string[];
  /** Copilot advertises adaptive thinking rather than a token budget. */
  adaptiveThinking?: boolean;
};

/** Image input as the listing states it: `supports.vision` or a `limits.vision` block. Undefined when neither is there. */
function listedImages(capabilities: Record<string, any> | undefined): boolean | undefined {
  const vision = capabilities?.supports?.vision;
  if (typeof vision === "boolean") return vision;
  const block = capabilities?.limits?.vision;
  return block && typeof block === "object" ? true : undefined;
}

/** Reasoning as the listing states it. Undefined when it names none of the signals, so Pi's table can decide. */
function listedReasoning(capabilities: Record<string, any> | undefined): boolean | undefined {
  const supports = capabilities?.supports;
  if (!supports || typeof supports !== "object") return undefined;
  const efforts = supports.reasoning_effort;
  if (Array.isArray(efforts)) return efforts.length > 0;
  if (typeof supports.adaptive_thinking === "boolean" && supports.adaptive_thinking) return true;
  if (typeof supports.max_thinking_budget === "number") return supports.max_thinking_budget > 0;
  return undefined;
}

/** The chat models Copilot offers this account, read from its listing now. */
export async function listCopilotModels(): Promise<CopilotModel[]> {
  const get = async (access: CopilotAccess) =>
    request("model listing", `${access.baseUrl}/models`, {
      headers: { Accept: "application/json", Authorization: `Bearer ${access.token}`, ...COPILOT_HEADERS },
    });
  let response = await get(await copilotAccess());
  // Copilot can drop a token before its stated expiry; renew once and retry.
  if (response.status === 401) response = await get(await copilotAccess({ forceRenew: true }));
  if (!response.ok) throw new CopilotError(`Copilot refused to list models: ${await describe(response)}`);

  const body = await json(response);
  const entries = Array.isArray(body.data) ? (body.data as Record<string, any>[]) : [];
  const limit = (value: unknown) => (typeof value === "number" && value > 0 ? value : undefined);
  return entries
    .filter((m) => typeof m?.id === "string")
    // Not filtered on model_picker_enabled: the real listing marks every entry false for this client.
    .filter((m) => (m.capabilities?.type ?? "chat") === "chat")
    .map((m) => ({
      policy: typeof m.policy?.state === "string" ? m.policy.state : undefined,
      endpoints: Array.isArray(m.supported_endpoints) ? (m.supported_endpoints as unknown[]).filter((e): e is string => typeof e === "string") : undefined,
      id: m.id as string,
      name: typeof m.name === "string" ? m.name : (m.id as string),
      contextWindow: limit(m.capabilities?.limits?.max_context_window_tokens),
      maxPromptTokens: limit(m.capabilities?.limits?.max_prompt_tokens),
      maxOutputTokens: limit(m.capabilities?.limits?.max_output_tokens),
      acceptsImages: listedImages(m.capabilities),
      reasoning: listedReasoning(m.capabilities),
      reasoningEfforts: Array.isArray(m.capabilities?.supports?.reasoning_effort)
        ? m.capabilities.supports.reasoning_effort.filter((effort: unknown): effort is string => typeof effort === "string")
        : undefined,
      adaptiveThinking: m.capabilities?.supports?.adaptive_thinking === true ? true : undefined,
    }));
}

/** The model listing as a plain-text table, one model per line. */
export function formatCopilotModels(models: CopilotModel[]): string {
  const cell = (value: number | undefined) => (value === undefined ? "unknown" : String(value));
  const rows = [
    ["model", "context", "max prompt", "max output", "policy"],
    ...models.map((m) => [m.id, cell(m.contextWindow), cell(m.maxPromptTokens), cell(m.maxOutputTokens), m.policy ?? ""]),
  ];
  const widths = rows[0]!.map((_, column) => Math.max(...rows.map((row) => row[column]!.length)));
  return rows.map((row) => row.map((text, column) => text.padEnd(widths[column]!)).join("  ").trimEnd()).join("\n");
}
