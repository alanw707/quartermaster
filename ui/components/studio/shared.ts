/** What the Studio's parts share: the dialog shown, a plan waiting for its session, and their words (part of the Studio: workflows, goals and workers; components/studio.tsx). */
import { signal } from "@preact/signals";
import { type Plan, type Progress } from "../../../src/studio.ts";

export type Mode = Plan["kind"] | "progress";
export const dialog = signal<{ id?: string; mode: Mode; plan?: Plan } | undefined>();
export const pending = signal<Plan | undefined>();
export const show = (id?: string, mode: Mode = "workflow") => {
  dialog.value = { id, mode };
};
export const hide = () => {
  dialog.value = undefined;
};
export const endpoint = (id: string) => "/api/sessions/" + encodeURIComponent(id);
export const active = (r?: Progress) => !!r && !["complete", "stopped"].includes(r.status);
export const names = { workflow: "Workflows", goal: "Set goal", workers: "Delegate", progress: "Progress" };
