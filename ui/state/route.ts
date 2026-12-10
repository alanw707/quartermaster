/**
 * Which view the page shows. A view is chosen by setting the route; the App
 * renders it. Every `go()` mounts the view afresh (its `seq` keys it), so
 * opening the view already shown reloads it, as following a link did before.
 */
import { signal } from "@preact/signals";
import { messageOf } from "../format.ts";

export type Route =
  | { view: "sessions" }
  | { view: "session"; id: string }
  | { view: "live"; id: string }
  | { view: "new" }
  | { view: "reprice"; id: string }
  | { view: "context"; id: string }
  | { view: "inspector"; id: string; n: number }
  | { view: "suggestions" }
  | { view: "error"; message: string }
  | { view: "none" };

/** The route shown, with a number that changes on every navigation. */
export const route = signal<{ seq: number; route: Route }>({ seq: 0, route: { view: "none" } });

export function go(next: Route): void {
  route.value = { seq: route.value.seq + 1, route: next };
}

/** Replace the view with an error, as a view that failed to load does. */
export function fail(error: unknown): void {
  go({ view: "error", message: messageOf(error) });
}

/** Open a session: its live view when this core is running it, else the past-session view. */
export function openSessionView(id: string, status?: string): void {
  go(status === "running" ? { view: "live", id } : { view: "session", id });
}
