import { scriptedProvider, type ScriptedProvider } from "./fake-provider.ts";

/**
 * A local fake of the GitHub and Copilot endpoints, so tests never contact the
 * real services. One server plays three hosts: github.com (device flow),
 * api.github.com (Copilot token exchange) and the Copilot API (model listing,
 * and chat in both wire formats Pi uses for Copilot: chat completions and, for
 * Claude models, Anthropic messages). Chat replies are scripted on
 * `fake.chat`, exactly as on the plain fake provider; a chat request whose
 * token is not current is answered 401 before it reaches the script.
 * `contextOverflow()` fails in Copilot's shape on its chat paths (400,
 * `model_max_prompt_tokens_exceeded`) and in Anthropic's on `/v1/messages`.
 */
export type FakeCopilotRequest = {
  method: string;
  path: string;
  headers: Record<string, string>;
  body: string;
};

export type FakeCopilotModel = {
  /** Raw JSON value, including malformed values for listing tests. */
  vision?: unknown;
  id: string;
  /** "chat" unless stated; Copilot also lists embedding models. */
  type?: string;
  contextWindow?: number;
  maxPrompt?: number;
  maxOutput?: number;
  pickerEnabled?: boolean;
  /** `policy.state` as Copilot reports it ("enabled", "disabled"); left out when undefined, as for many real entries. */
  policy?: string;
  /** `supported_endpoints` as Copilot lists them; left out when undefined, as for `gpt-4.1`. The fake refuses a chat request on any other. */
  endpoints?: string[];
  /** `capabilities.supports`, as the real listing gives it; left out when undefined. */
  supports?: Record<string, unknown>;
};

export type FakeCopilot = {
  url: string;
  /** Point every address `qm` uses for GitHub and Copilot at this server. */
  env: Record<string, string>;
  requests: FakeCopilotRequest[];
  /** Requests received on one path. */
  hits(path: string): FakeCopilotRequest[];
  deviceCode: string;
  userCode: string;
  githubToken: string;
  /** Every short-lived Copilot token issued so far, oldest first. */
  copilotTokens: string[];
  /** How many polls answer "authorization_pending" before approval. */
  pendingPolls: number;
  /** When set, polling ends with this device-flow error, e.g. "access_denied". */
  denyWith?: string;
  /** Lifetime of the next Copilot tokens issued; negative issues expired ones. */
  tokenLifetimeSeconds: number;
  /** When false, the account has no Copilot access and the exchange is refused. */
  hasCopilot: boolean;
  models: FakeCopilotModel[];
  /** The scripted chat replies; `chat.requests` holds every chat request that got past the token check. */
  chat: ScriptedProvider;
  /** Make every Copilot token issued so far answer 401, as if Copilot had dropped them early. */
  revokeTokens(): void;
  stop(): Promise<void>;
};

const CHAT_PATHS = ["/chat/completions", "/v1/messages", "/responses"];

export const DEFAULT_MODELS: FakeCopilotModel[] = [
  // Deliberately lower than the native providers' limits (ADR-0004).
  // Endpoints as the real listing gave them for these families on 2026-12-08.
  { id: "claude-sonnet-4.5", contextWindow: 144000, maxPrompt: 128000, maxOutput: 16000, endpoints: ["/v1/messages", "/chat/completions"] },
  { id: "gpt-5", contextWindow: 264000, maxPrompt: 128000, maxOutput: 64000, endpoints: ["/responses", "ws:/responses"] },
  // Chat completions through Pi. Pi's own table says 128,000. The real entry names no endpoints.
  { id: "gpt-4.1", contextWindow: 128000, maxPrompt: 64000, maxOutput: 16384 },
  // Anthropic messages through Pi. Pi's own table says 1,000,000.
  { id: "claude-sonnet-4.6", contextWindow: 200000, maxPrompt: 128000, maxOutput: 32000, endpoints: ["/v1/messages", "/chat/completions"] },
  { id: "text-embedding-3-small", type: "embeddings" },
];

export function startFakeCopilot(): FakeCopilot {
  const requests: FakeCopilotRequest[] = [];
  const expiry = new Map<string, number>();
  let polls = 0;
  const chat = scriptedProvider();
  const tokenIsGood = (bearer: string) => {
    const expiresAt = expiry.get(bearer);
    return expiresAt !== undefined && expiresAt > Date.now() / 1000;
  };

  const server = Bun.serve({
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      if (request.method === "POST" && CHAT_PATHS.includes(url.pathname)) {
        const headers = Object.fromEntries(request.headers);
        requests.push({ method: request.method, path: url.pathname, headers, body: "" });
        if (!tokenIsGood((headers.authorization ?? "").replace(/^Bearer /, ""))) {
          return new Response("unauthorized: token expired", { status: 401 });
        }
        // A model is served only on the endpoints its listing entry names (when it names any).
        const { model } = (await request.clone().json()) as { model?: string };
        const listed = fake.models.find((m) => m.id === model);
        if (listed?.endpoints && !listed.endpoints.includes(url.pathname)) {
          return Response.json(
            { error: { message: `model ${model} is not supported via ${url.pathname}`, code: "unsupported_api_for_model" } },
            { status: 400 },
          );
        }
        return (await chat.handle(request))!;
      }
      const headers = Object.fromEntries(request.headers);
      const body = await request.text();
      requests.push({ method: request.method, path: url.pathname, headers, body });
      const form = new URLSearchParams(body);
      const bearer = (headers.authorization ?? "").replace(/^(Bearer|token) /, "");

      if (request.method === "POST" && url.pathname === "/login/device/code") {
        if (!form.get("client_id")) return Response.json({ error: "missing client_id" }, { status: 400 });
        return Response.json({
          device_code: fake.deviceCode,
          user_code: fake.userCode,
          verification_uri: "https://github.com/login/device",
          expires_in: 900,
          interval: 0.05,
        });
      }

      if (request.method === "POST" && url.pathname === "/login/oauth/access_token") {
        if (form.get("device_code") !== fake.deviceCode) return Response.json({ error: "incorrect_device_code" });
        if (form.get("grant_type") !== "urn:ietf:params:oauth:grant-type:device_code") return Response.json({ error: "unsupported_grant_type" });
        if (polls++ < fake.pendingPolls) return Response.json({ error: "authorization_pending", error_description: "The authorization request is still pending." });
        if (fake.denyWith) return Response.json({ error: fake.denyWith, error_description: "The user has denied your application access." });
        return Response.json({ access_token: fake.githubToken, token_type: "bearer", scope: "read:user" });
      }

      if (request.method === "GET" && url.pathname === "/copilot_internal/v2/token") {
        if (bearer !== fake.githubToken) return Response.json({ message: "Bad credentials" }, { status: 401 });
        if (!fake.hasCopilot) return Response.json({ message: "Resource not accessible by integration" }, { status: 403 });
        const expiresAt = Math.floor(Date.now() / 1000) + fake.tokenLifetimeSeconds;
        const token = `tid=fake${fake.copilotTokens.length + 1};exp=${expiresAt};proxy-ep=proxy.fake.invalid;8f:secretsignature${fake.copilotTokens.length + 1}`;
        fake.copilotTokens.push(token);
        expiry.set(token, expiresAt);
        return Response.json({ token, expires_at: expiresAt, refresh_in: 1500, endpoints: { api: fake.url } });
      }

      if (request.method === "GET" && url.pathname === "/models") {
        if (!tokenIsGood(bearer)) return new Response("unauthorized: token expired", { status: 401 });
        return Response.json({
          object: "list",
          data: fake.models.map((m) => ({
            id: m.id,
            name: m.id,
            object: "model",
            vendor: "fake",
            // The real listing (checked 2026-12-08) marks every entry false for this client.
            model_picker_enabled: m.pickerEnabled ?? false,
            ...(m.policy ? { policy: { state: m.policy } } : {}),
            ...(m.endpoints ? { supported_endpoints: m.endpoints } : {}),
            capabilities: {
              type: m.type ?? "chat",
              family: m.id,
              ...(m.vision === undefined && !m.supports ? {} : { supports: { ...(m.supports ?? {}), ...(m.vision === undefined ? {} : { vision: m.vision }) } }),
              limits: {
                max_context_window_tokens: m.contextWindow,
                max_prompt_tokens: m.maxPrompt,
                max_output_tokens: m.maxOutput,
              },
            },
          })),
        });
      }

      return new Response("not found", { status: 404 });
    },
  });

  const url = `http://localhost:${server.port}`;
  const fake: FakeCopilot = {
    url,
    env: { QM_GITHUB_BASE_URL: url, QM_GITHUB_API_BASE_URL: url, QM_COPILOT_BASE_URL: url },
    requests,
    hits: (path) => requests.filter((r) => r.path === path),
    deviceCode: "fake-device-code-3f9a1c77d2",
    userCode: "WDJB-MJHT",
    githubToken: "gho_fakeGithubToken0000notreal",
    copilotTokens: [],
    pendingPolls: 2,
    tokenLifetimeSeconds: 1800,
    hasCopilot: true,
    models: [...DEFAULT_MODELS],
    chat,
    revokeTokens: () => {
      for (const token of expiry.keys()) expiry.set(token, 0);
    },
    stop: () => server.stop(true),
  };
  return fake;
}
