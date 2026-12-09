/**
 * Handoffs in the page (ticket 07): the panel that shows a Handoff in an
 * editable text area with the settings to start from it (the same fields as
 * the new-session form, defaulting to the old session's), and the choices
 * after a drafting failure. Every step is one of the serve API's Handoff
 * resources, the core operations `qm run` drives.
 */
import { post } from "./api.ts";
import { el } from "./dom.ts";
import { field, problemLine, settingsFields, showLive } from "./live.ts";
import { run, sessionLink } from "./main.ts";

/** What `qm run` says when no Handoff was drafted, by reason. */
export const NO_HANDOFF: Record<string, string> = {
  failed: "the drafting request failed",
  interrupted: "the drafting turn was interrupted",
  no_text: "the reply had no text",
};

const base = (sessionId: string) => `/api/sessions/${encodeURIComponent(sessionId)}/handoff`;

/** A Handoff's heading, marked when it was built by fixed rules. */
const heading = (handoff: any) => el("h3", {}, handoff.drafted === "rules" ? "Handoff (rule-built)" : "Handoff");

/**
 * A Handoff not yet started: its text to edit, marked rule-built when it is,
 * the provider, model, folder and permission level to start with, and Start
 * and Leave. Start opens the new session's live view; Leave starts nothing,
 * and the Handoff can be started later from the session's view.
 */
export async function handoffPanel(handoff: any): Promise<HTMLElement> {
  const { problem, say } = problemLine();
  const ruleBuilt = handoff.drafted === "rules";
  const text = el("textarea", { name: "text", rows: "16", cols: "90" });
  text.value = handoff.text;
  const settings = await settingsFields(say, handoff);
  const leave = el("button", { type: "button" }, "Leave");
  const panel = el(
    "form",
    { id: "handoff-panel" },
    heading(handoff),
    ...(ruleBuilt ? [el("p", { class: "notice" }, "Built by fixed rules from the record: Decisions made, Next steps and Open questions are left empty.")] : []),
    field("Handoff text", text),
    ...settings.fields,
    el("p", {}, el("button", { type: "submit" }, "Start new session"), " ", leave),
    problem,
  );
  panel.addEventListener("submit", async (event) => {
    event.preventDefault();
    say(undefined);
    try {
      const started = await post(`${base(handoff.sessionId)}/start`, { text: text.value, ...settings.values() });
      run(() => showLive(started.id));
    } catch (error) {
      // A second start names the session already started from this Handoff.
      say((error as Error).message);
    }
  });
  leave.addEventListener("click", () => {
    panel.replaceWith(el("p", { class: "facts" }, "Handoff left unstarted. It can be started later from this session's view."));
  });
  return panel;
}

/** A Handoff already started: the session it started, and its text as drafted. */
export function handoffStarted(handoff: any): HTMLElement {
  return el(
    "div",
    { id: "handoff-started" },
    heading(handoff),
    el("p", {}, "This Handoff started session ", sessionLink(handoff.startedSessionId), "."),
    el("details", {}, el("summary", {}, "Handoff as drafted"), el("pre", {}, handoff.text)),
  );
}

/** A session's Handoff for its view: the panel when not yet started, else what it started. Nothing without one. */
export async function handoffSection(handoff: any | null): Promise<Node[]> {
  if (!handoff) return [];
  return [handoff.startedSessionId ? handoffStarted(handoff) : await handoffPanel(handoff)];
}

/**
 * After a drafting failure (not at the context limit) or a reply with no
 * text, the same choice `qm run` offers: retry drafting, or build the Handoff
 * by fixed rules. Either answer arrives on the session's stream.
 */
export function draftingChoices(sessionId: string, failure: { reason: string; error?: string }, say: (text: string | undefined) => void): HTMLElement {
  const retry = el("button", { type: "button" }, "Retry drafting");
  const rules = el("button", { type: "button" }, "Build by fixed rules");
  const choices = el(
    "div",
    { class: "item failure", id: "drafting-choices" },
    el("pre", {}, `No Handoff yet: ${NO_HANDOFF[failure.reason] ?? failure.reason}${failure.error ? `: ${failure.error}` : ""}.`),
    el("p", {}, retry, " ", rules),
  );
  const choose = (path: string) => async () => {
    say(undefined);
    try {
      await post(path, {});
      choices.remove();
    } catch (error) {
      say((error as Error).message);
    }
  };
  retry.addEventListener("click", choose(base(sessionId)));
  rules.addEventListener("click", choose(`${base(sessionId)}/rules`));
  return choices;
}
