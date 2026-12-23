/** What the Studio's parts share: the dialog shown, and picking a run for a session (part of the Studio: workflows, goals and workers; components/studio.tsx). */
import { signal } from "@preact/signals";
import type { PlanPick } from "../../../src/plan-draft.ts";
import { type Progress } from "../../../src/studio.ts";
import { pendingPick } from "../../state/plan-pick.ts";
import { go } from "../../state/route.ts";
import type { LiveSession } from "../../state/sessions.ts";

export const dialog = signal<{ id?: string; mode: "pick" | "progress" } | undefined>();
export const show = (id?: string, mode: "pick" | "progress" = "pick") => {
  dialog.value = { id, mode };
};
export const hide = () => {
  dialog.value = undefined;
};
export const endpoint = (id: string) => "/api/sessions/" + encodeURIComponent(id);
export const active = (r?: Progress) => !!r && !["complete", "stopped"].includes(r.status);

/** Mark the next message as what `pick` is about: in the session shown, or in a new one. */
export function choose(pick: PlanPick, session?: LiveSession): void {
  if (session && !session.start?.chatOnly) {
    session.pick.value = pick;
    requestAnimationFrame(() => document.querySelector<HTMLElement>("#field-message")?.focus());
    return;
  }
  pendingPick.value = pick;
  go({ view: "new" });
}
