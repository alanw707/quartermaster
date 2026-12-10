/**
 * Handoffs in the page: a Handoff ready to start (its text and the settings
 * to start with, defaulting to the old session's), and the steps the serve
 * API's Handoff resources take, the core operations `qm run` drives.
 */
import { signal, type Signal } from "@preact/signals";
import { post } from "../api.ts";
import { startForm, type Problem, type StartForm } from "./start-settings.ts";

/** What `qm run` says when no Handoff was drafted, by reason. */
export const NO_HANDOFF: Record<string, string> = {
  failed: "the drafting request failed",
  interrupted: "the drafting turn was interrupted",
  no_text: "the reply had no text",
};

export const handoffPath = (sessionId: string) => `/api/sessions/${encodeURIComponent(sessionId)}/handoff`;

/** A Handoff not yet started, with what its panel edits. */
export type ReadyHandoff = {
  handoff: any;
  text: Signal<string>;
  form: StartForm;
  problem: Problem;
};

/** A Handoff not yet started, its settings' fields loaded (the provider's models listed) so the panel shows complete. */
export async function readyHandoff(handoff: any): Promise<ReadyHandoff> {
  const problem: Problem = signal(undefined);
  const form = await startForm(problem, handoff);
  return { handoff, text: signal(handoff.text as string), form, problem };
}

/** Start the next session from a Handoff, with its (edited) text; the new session's id. */
export async function startFromHandoff(ready: ReadyHandoff): Promise<string> {
  const started = await post(`${handoffPath(ready.handoff.sessionId)}/start`, { text: ready.text.value, ...ready.form.values() });
  return started.id;
}
