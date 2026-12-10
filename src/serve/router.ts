import { ConfigError } from "../settings.ts";

/**
 * A small router for `qm serve`'s API. Routes are a method and a path pattern
 * whose `:name` segments become `params`:
 *
 *   router.get("/api/sessions/:id/cost", ({ params }) => json(costOf(params.id)));
 *
 * A handler returns a Response (or a promise of one), so a streaming endpoint
 * is a handler that returns a Response over a ReadableStream. Throw an
 * `ApiError` to answer with its status and a JSON `{ error }` body.
 */

export type RouteContext = {
  request: Request;
  url: URL;
  params: Record<string, string>;
};

export type Handler = (context: RouteContext) => Response | Promise<Response>;

type Route = { method: string; segments: string[]; handler: Handler };

/** An error the API answers with: `status` and a JSON body `{ error: message, ...details }`. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly details: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

/** A JSON response. */
export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8" } });
}

export class Router {
  private routes: Route[] = [];

  add(method: string, pattern: string, handler: Handler): this {
    this.routes.push({ method, segments: pattern.split("/").filter(Boolean), handler });
    return this;
  }

  get(pattern: string, handler: Handler): this {
    return this.add("GET", pattern, handler);
  }

  post(pattern: string, handler: Handler): this {
    return this.add("POST", pattern, handler);
  }

  put(pattern: string, handler: Handler): this {
    return this.add("PUT", pattern, handler);
  }

  delete(pattern: string, handler: Handler): this {
    return this.add("DELETE", pattern, handler);
  }

  /** The route's response, or undefined when no route has this path. A known path with another method is 405. */
  async handle(request: Request, url: URL): Promise<Response | undefined> {
    const parts = url.pathname.split("/").filter(Boolean);
    let pathKnown = false;
    for (const route of this.routes) {
      const params = match(route.segments, parts);
      if (!params) continue;
      pathKnown = true;
      if (route.method !== request.method) continue;
      try {
        return await route.handler({ request, url, params });
      } catch (error) {
        if (error instanceof ApiError) return json({ error: error.message, ...error.details }, error.status);
        // A config file that cannot be used (settings.ts): the developer fixes the file, so 400, naming it.
        if (error instanceof ConfigError) return json({ error: error.message, file: error.file }, 400);
        throw error;
      }
    }
    return pathKnown ? json({ error: `${request.method} is not allowed here` }, 405) : undefined;
  }
}

function match(pattern: string[], parts: string[]): Record<string, string> | undefined {
  if (pattern.length !== parts.length) return undefined;
  const params: Record<string, string> = {};
  for (const [i, segment] of pattern.entries()) {
    const part = parts[i]!;
    if (segment.startsWith(":")) {
      try {
        params[segment.slice(1)] = decodeURIComponent(part);
      } catch {
        return undefined;
      }
    } else if (segment !== part) {
      return undefined;
    }
  }
  return params;
}
