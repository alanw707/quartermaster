/**
 * A local fake of the GitHub and Copilot endpoints that login and model
 * listing use, so tests never contact the real services. One server plays
 * three hosts: github.com (device flow), api.github.com (Copilot token
 * exchange) and the Copilot API (model listing).
 */
export type FakeCopilotRequest = {
  method: string;
  path: string;
  headers: Record<string, string>;
  body: string;
};

export type FakeCopilotModel = {
  id: string;
  /** "chat" unless stated; Copilot also lists embedding models. */
  type?: string;
  contextWindow?: number;
  maxPrompt?: number;
  maxOutput?: number;
  pickerEnabled?: boolean;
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
  stop(): Promise<void>;
};

export const DEFAULT_MODELS: FakeCopilotModel[] = [
  // Deliberately lower than the native providers' limits (ADR-0004).
  { id: "claude-sonnet-4.5", contextWindow: 144000, maxPrompt: 128000, maxOutput: 16000 },
  { id: "gpt-5", contextWindow: 264000, maxPrompt: 128000, maxOutput: 64000 },
  { id: "text-embedding-3-small", type: "embeddings" },
];

export function startFakeCopilot(): FakeCopilot {
  const requests: FakeCopilotRequest[] = [];
  const expiry = new Map<string, number>();
  let polls = 0;

  const server = Bun.serve({
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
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
        const expiresAt = expiry.get(bearer);
        if (expiresAt === undefined || expiresAt <= Date.now() / 1000) return new Response("unauthorized: token expired", { status: 401 });
        return Response.json({
          object: "list",
          data: fake.models.map((m) => ({
            id: m.id,
            name: m.id,
            object: "model",
            vendor: "fake",
            model_picker_enabled: m.pickerEnabled ?? true,
            capabilities: {
              type: m.type ?? "chat",
              family: m.id,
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
    stop: () => server.stop(true),
  };
  return fake;
}
