/**
 * The pull request of each session's branch (ADR-0036), read once for the footer's line and the
 * Changes tab.
 */
import { signal } from "@preact/signals";
import type { PullView } from "../../src/serve/pulls-api.ts";
import { api } from "../api.ts";
import { drawerOpen, drawerTab } from "./drawer.ts";

export type { PullForm, PullView } from "../../src/serve/pulls-api.ts";

export const pulls = signal<ReadonlyMap<string, PullView>>(new Map());
/** The session whose form the footer asked to open. */
export const pullAsked = signal<string | undefined>(undefined);

export const pullPath = (id: string, rest = "") => `/api/sessions/${encodeURIComponent(id)}/pull${rest}`;

const asked = new Map<string, number>();

/** Read it again. A failure leaves what was shown: the network comes and goes, and the line is a quiet one. */
export async function loadPull(id: string): Promise<void> {
  const mine = (asked.get(id) ?? 0) + 1;
  asked.set(id, mine);
  const view = await api<PullView>(pullPath(id)).catch(() => undefined);
  if (!view || asked.get(id) !== mine || JSON.stringify(view) === JSON.stringify(pulls.peek().get(id))) return;
  pulls.value = new Map(pulls.peek()).set(id, view);
}

/** Open the drawer at the pull request, with its form when there is none yet. */
export function showPull(id: string): void {
  if (pulls.peek().get(id)?.pull === undefined) pullAsked.value = id;
  drawerTab.value = "changes";
  drawerOpen.value = true;
}
