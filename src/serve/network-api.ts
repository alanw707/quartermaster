import { readNetworkLog } from "../network-log.ts";
import { ApiError, json, type Router } from "./router.ts";

/**
 * The network log (`src/network-log.ts`), for the app:
 *
 *   GET /api/network?limit=&before=
 *     { entries: [{ id, time, provider, feature, method, url, status?, durationMs, bytes?, error? }], next: number | null }
 *
 * Entries are newest first. `id` is the entry's line number in
 * `network.jsonl`, from 0; it never changes, since the log is only appended
 * to. `before` (an id) gives only older entries: pass the answer's `next` to
 * read the next page, which is null when there is none. `limit` is 1 to 1000,
 * 100 when absent. A failed call has `error` and no `status`.
 */

const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 1000;

function whole(url: URL, name: string, min: number, max: number): number | undefined {
  const text = url.searchParams.get(name);
  if (text === null || text === "") return undefined;
  const value = Number(text);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new ApiError(400, `${name} must be a whole number from ${min} to ${max}`);
  }
  return value;
}

export function addNetworkRoutes(router: Router): void {
  router.get("/api/network", ({ url }) => {
    const limit = whole(url, "limit", 1, MAX_LIMIT) ?? DEFAULT_LIMIT;
    const before = whole(url, "before", 0, Number.MAX_SAFE_INTEGER);
    return json(readNetworkLog({ limit, before }));
  });
}
