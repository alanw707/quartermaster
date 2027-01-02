/**
 * Which view the page's middle pane shows. A view is chosen by setting the
 * route; the App renders it. Every `go()` mounts the view afresh (its `seq`
 * keys it), so opening the view already shown reloads it, as following a
 * link did before.
 *
 * `{ view: "live", id }` shows the tab of open session `id`
 * (state/sessions.ts). A tab's session stays open, its stream connected,
 * while other views are shown, until the tab is closed.
 */
import { computed, signal } from "@preact/signals";
import { messageOf } from "../format.ts";

export type WorkPosition = { query: string; scroll: number; row: string };

export type Route =
  | { view: "center"; conversation?: string; job?: string; threadTop?: number; jobTop?: number; workPosition?: WorkPosition }
  | { view: "bots" }
  | { view: "projects" }
  | { view: "maintenance" }
  | { view: "sessions" }
  | { view: "session"; id: string; backToJob?: { conversation?: string; job: string; threadTop?: number; jobTop: number; workPosition?: WorkPosition } }
  | { view: "live"; id: string }
  /** A new session in the default project folder, or in `folder`; `choose` leaves the folder to be picked. */
  | { view: "new"; bot?: import("../../src/bot-names.ts").BotName; center?: boolean; choose?: boolean; fromChat?: string; folder?: string; story?: { id: string; projectId: string; revision: number; text: string } }
  | { view: "reprice"; id: string }
  | { view: "context"; id: string }
  | { view: "inspector"; id: string; n: number }
  | { view: "suggestions" }
  | { view: "settings" }
  /** The logins; `provider` is the one a "log in" link came for, shown first in view. */
  | { view: "providers"; provider?: string; returnTo?: Extract<Route, { view: "new" }> }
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

/** Open a session: its tab when this core is running it, else the past-session view. */
export function openSessionView(id: string, status?: string): void {
  go(status === "running" ? { view: "live", id } : { view: "session", id });
}

/** The session the middle pane shows (a tab, or a view of one session): the one whose analysis the drawer shows. */
export const currentSessionId = computed(() => {
  const current = route.value.route;
  return "id" in current ? current.id : undefined;
});
