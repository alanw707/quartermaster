import { timingSafeEqual } from "node:crypto";
import { bundleUi } from "./bundle-ui.ts" with { type: "macro" };
import { addComposerRoutes, readyShell } from "./composer-api.ts";
import { addContextRoutes } from "./context-api.ts";
import { addInspectorRoutes } from "./inspector-api.ts";
import { addHandoffRoutes } from "./handoff-api.ts";
import { addLiveRoutes } from "./live-api.ts";
import { addWorkspaceRoutes } from "./workspace-api.ts";
import { addNetworkRoutes } from "./network-api.ts";
import { LiveSessions } from "./live-sessions.ts";
import { Logins } from "./logins.ts";
import { addProviderRoutes } from "./providers-api.ts";
import { addQueueRoutes } from "./queue-api.ts";
import { addPreviewRoutes } from "./preview-api.ts";
import { addSessionRoutes } from "./sessions-api.ts";
import { addSessionEventRoutes } from "./session-events-api.ts";
import { addBotRoutes } from "./bots-api.ts";
import { addSettingsRoutes } from "./settings-api.ts";
import { addExtensibleRoutes } from "./extensible-api.ts";
import { addProposalRoutes } from "./proposals-api.ts";
import { addChangesRoutes } from "./changes-api.ts";
import { addCheckRoutes } from "./checks-api.ts";
import { addPullRoutes } from "./pulls-api.ts";
import { addCombinedRoutes } from "./combined-api.ts";
import { addStartRoutes } from "./start-api.ts";
import { addRepriceRoutes } from "./reprice-api.ts";
import { addSuggestionRoutes } from "./suggestions-api.ts";
import { addEvalRoutes } from "./eval-api.ts";
import { addUpdateRoutes, Updates } from "./update-api.ts";
import { json, Router } from "./router.ts";
import { appearanceAttributeText, DEFAULT_APPEARANCE } from "../appearance.ts";
import { loadSettings } from "../settings.ts";

/**
 * `qm serve`: the core as a local server for the desktop app (ADR-0009),
 * which accepts only the app that started it (ADR-0010):
 *
 *   - it listens on 127.0.0.1 only;
 *   - every request must name the core's own address as its `Host`, and any
 *     `Origin` must be the core's own (403 otherwise), which defeats DNS
 *     rebinding;
 *   - every API request must carry `Authorization: Bearer <token>` (401
 *     otherwise). The page's own files carry no data and need no token.
 *
 * The token is made at random per launch (or taken from QM_SERVE_TOKEN in
 * tests). It appears only in the address line printed on stdout, in the
 * fragment of the page address, and is never written to a record or a log.
 */

/** The page, bundled when the core is built (see bundle-ui.ts). */
const PAGE = bundleUi();
const html = process.env.QM_APP_PID && process.env.QM_WINDOW_GRAPHICS === "smooth"
  ? PAGE.html.replace("<html ", "<html data-smooth ")
  : PAGE.html;

/** A path of the page: its body, its type, and `immutable` for a content-hashed path, cached for good. */
type StaticFile = { body: string | Uint8Array; type: string; immutable?: true };

const STATIC: Record<string, StaticFile> = {
  "/": { body: html, type: "text/html; charset=utf-8" },
  "/index.html": { body: html, type: "text/html; charset=utf-8" },
  "/app.js": { body: PAGE.js, type: "text/javascript; charset=utf-8" },
  "/style.css": { body: PAGE.css, type: "text/css; charset=utf-8" },
  // The parts of the page loaded on demand, such as the highlighter's languages (ticket 09).
  ...Object.fromEntries(Object.entries(PAGE.chunks).map(([path, body]) => [`/${path}`, { body, type: "text/javascript; charset=utf-8" }])),
  // The fonts, by a path named for their content (#36): the stylesheet points at it, and it never changes.
  ...Object.fromEntries(Object.entries(PAGE.fonts).map(([path, base64]) => [`/${path}`, { body: Uint8Array.from(Buffer.from(base64, "base64")), type: "font/woff2", immutable: true as const }])),
};

export type ServeOptions = {
  /** 0, the default, lets the OS pick a free port. */
  port?: number;
  token?: string;
};

export type Core = {
  /** The core's origin, `http://127.0.0.1:<port>`. */
  address: string;
  /** The page's address, with the token in its fragment. */
  open: string;
  /** End every running session with reason `app_closed`, then stop listening. */
  stop(): Promise<void>;
};

function newToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return Buffer.from(bytes).toString("base64url");
}

function sameSecret(given: string, token: string): boolean {
  const a = Buffer.from(given);
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** All API routes. Later endpoints are added here, each module adding its own. */
function apiRouter(live: LiveSessions, logins: Logins, updates: Updates): Router {
  const router = new Router();
  // Before the session routes, so `/api/sessions/events` is not taken for a session id.
  addSessionEventRoutes(router, live, updates);
  addSessionRoutes(router, live);
  addPreviewRoutes(router);
  addStartRoutes(router);
  addInspectorRoutes(router);
  addLiveRoutes(router, live);
  addWorkspaceRoutes(router, live);
  addHandoffRoutes(router, live);
  addComposerRoutes(router, live);
  addQueueRoutes(router, live);
  addProviderRoutes(router, logins);
  addRepriceRoutes(router, live);
  addContextRoutes(router, live);
  addSuggestionRoutes(router);
  addEvalRoutes(router);
  addNetworkRoutes(router);
  addSettingsRoutes(router);
  addBotRoutes(router);
  addUpdateRoutes(router, updates);
  addExtensibleRoutes(router);
  addProposalRoutes(router);
  addChangesRoutes(router, live);
  addCheckRoutes(router, live);
  addPullRoutes(router, live);
  addCombinedRoutes(router, live);
  return router;
}

export function startCore(options: ServeOptions = {}): Core {
  const token = options.token || newToken();
  const live = new LiveSessions();
  const logins = new Logins();
  // Self-update of an npm install (update-api.ts): checks at launch and every few hours.
  const updates = new Updates(live);
  const router = apiRouter(live, logins, updates);
  let host = "";
  let origin = "";

  updates.start();
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: options.port ?? 0,
    // Streams (later tickets) stay open for as long as a turn runs.
    idleTimeout: 0,
    async fetch(request) {
      if (request.headers.get("host") !== host) return json({ error: "foreign Host" }, 403);
      const requestOrigin = request.headers.get("origin");
      if (requestOrigin !== null && requestOrigin !== origin) return json({ error: "foreign Origin" }, 403);

      const url = new URL(request.url);
      if (!url.pathname.startsWith("/api/")) {
        const file = request.method === "GET" ? STATIC[url.pathname] : undefined;
        if (!file) return new Response("Not found", { status: 404 });
        const body = file.body === html ? withAppearance(html) : file.body;
        return new Response(body, { headers: { "content-type": file.type, "cache-control": file.immutable ? "public, max-age=31536000, immutable" : "no-store" } });
      }

      const authorization = request.headers.get("authorization") ?? "";
      const given = authorization.startsWith("Bearer ") ? authorization.slice("Bearer ".length) : "";
      if (!sameSecret(given, token)) return json({ error: "missing or wrong token" }, 401);

      try {
        return (await router.handle(request, url)) ?? json({ error: `no such resource: ${url.pathname}` }, 404);
      } catch (error) {
        // The page keeps working and shows the error (story 65). The token is never in it.
        console.error(`qm serve: ${request.method} ${url.pathname} failed: ${(error as Error).stack ?? error}`);
        return json({ error: (error as Error).message ?? String(error) }, 500);
      }
    },
  });

  host = `127.0.0.1:${server.port}`;
  origin = `http://${host}`;
  // Windows can hold a shell's start up for seconds: spent now, not at the first command. A head start only.
  try { readyShell(); } catch { /* a settings file that cannot be read is said where it is used */ }
  let stopping: Promise<void> | undefined;
  return {
    address: origin,
    open: `${origin}/#token=${token}`,
    stop: () => stopping ??= (async () => {
      try {
        updates.stop();
        // Before the server stops, so each open stream hears `session_ended`.
        const results = await Promise.allSettled([live.endAll("app_closed"), logins.cancelAll()]);
        const failures = results.flatMap((result) => result.status === "rejected" ? [result.reason] : []);
        if (failures.length) throw new AggregateError(failures, "could not cleanly stop qm serve");
      } finally {
        await server.stop(true);
      }
    })(),
  };
}

/** `qm serve [--port <n>]`: run until stdin closes, as the app's shell closes it on exit. */
export async function serve(options: ServeOptions): Promise<void> {
  const core = startCore({ ...options, token: options.token ?? process.env.QM_SERVE_TOKEN });
  process.stdout.write(JSON.stringify({ address: core.address, open: core.open }) + "\n");
  const reader = Bun.stdin.stream().getReader();
  while (!(await reader.read()).done) {
    // Input is not used yet; the core only waits for stdin to close.
  }
  await core.stop();
}

/**
 * The page as served now: its `<html>` carries the user's appearance (#121),
 * read on each load so a change in Settings, or by hand, shows on the next.
 */
function withAppearance(page: string): string {
  let appearance = DEFAULT_APPEARANCE, zoom = 1;
  try { ({ appearance, zoom } = loadSettings().settings.desktop); } catch { /* A broken file keeps today's look; Settings says what is wrong. */ }
  return page.replace("<html ", `<html${appearanceAttributeText(appearance)}${zoom === 1 ? "" : ` data-zoom="${zoom}"`} `);
}
