/**
 * Running sessions in the page: the new-session form and the live session
 * view. The live view shows the exchange so far (from the record), then
 * follows the session's event stream: reply text as it streams, tool calls
 * and their results, permission prompts (with allow and deny buttons) and
 * decisions, the usage lines, warnings and failure lines in the command
 * line's words. An interrupt button stops the running turn.
 */
import { api, post, stream } from "./api.ts";
import { el } from "./dom.ts";
import { exchangeItem, onLeave, run, show } from "./main.ts";
import { draftingChoices, handoffPanel, NO_HANDOFF } from "./handoff.ts";

const count = (n: number) => n.toLocaleString("en-US");

/** A labelled form field; its id comes from the label. */
export function field(label: string, control: HTMLElement): HTMLElement {
  const id = `field-${label.toLowerCase().replace(/\W+/g, "-")}`;
  control.id = id;
  return el("p", { class: "field" }, el("label", { for: id }, label), control);
}

/** A paragraph for problems, hidden while empty, and the function that shows one (or clears it with undefined). */
export function problemLine(): { problem: HTMLElement; say: (text: string | undefined) => void } {
  const problem = el("p", { class: "error", role: "alert", hidden: "" });
  const say = (text: string | undefined) => {
    problem.textContent = text ?? "";
    problem.hidden = !text;
  };
  return { problem, say };
}

/** The line `qm run` prints for a streamed event (its `cli` text), without the blank lines around it. */
const cliLine = (event: { cli: { out: string; err: string } }) => (event.cli.out + event.cli.err).trim();

/** The settings a session starts with, as a client gives them. */
export type StartSettings = { provider: string; model: string; cwd: string; permissionLevel: string };

/**
 * The provider, model, project folder and permission level fields, shared by
 * the new-session form and the Handoff panel. The model list is the
 * provider's, each with its context limit. With `defaults`, each field starts
 * at its value.
 */
export async function settingsFields(say: (text: string | undefined) => void, defaults?: StartSettings): Promise<{ fields: HTMLElement[]; values(): StartSettings }> {
  const { providers } = await api("/api/providers");
  const provider = el("select", { name: "provider" }, el("option", { value: "" }, "choose a provider"), ...providers.map((p: any) => el("option", { value: p.name }, p.name)));
  const model = el("select", { name: "model", required: "" });
  const folder = el("input", { name: "cwd", type: "text", required: "", placeholder: "C:\\path\\to\\project", size: "60" });
  const level = el(
    "select",
    { name: "permissionLevel" },
    el("option", { value: "ask" }, "ask: before every write, edit and command"),
    el("option", { value: "allow-edits" }, "allow-edits: writes and edits go ahead, commands still ask"),
  );

  const listModels = async (chosen?: string) => {
    model.replaceChildren();
    say(undefined);
    if (!provider.value) return;
    try {
      const listed = await api(`/api/providers/${encodeURIComponent(provider.value)}/models`);
      model.replaceChildren(
        ...listed.models.map((m: any) =>
          el("option", { value: m.id }, m.contextLimit ? `${m.id} (${count(m.contextLimit.tokens)} tokens)` : `${m.id} (limit unknown)`),
        ),
      );
    } catch (error) {
      // A missing login names the command that logs in.
      say((error as Error).message);
    }
    if (chosen) {
      // A model the listing leaves out (such as a hidden one) is still the session's to keep.
      if (![...model.options].some((option) => option.value === chosen)) model.append(el("option", { value: chosen }, chosen));
      model.value = chosen;
    }
  };
  provider.addEventListener("change", () => listModels());
  if (defaults) {
    provider.value = defaults.provider;
    folder.value = defaults.cwd;
    level.value = defaults.permissionLevel;
    await listModels(defaults.model);
  }
  return {
    fields: [field("Provider", provider), field("Model", model), field("Project folder", folder), field("Permissions", level)],
    values: () => ({ provider: provider.value, model: model.value, cwd: folder.value.trim(), permissionLevel: level.value }),
  };
}

export async function showNewSession(): Promise<void> {
  const { problem, say } = problemLine();
  const settings = await settingsFields(say);
  const form = el("form", { id: "new-session-form" }, ...settings.fields, el("p", {}, el("button", { type: "submit" }, "Start")), problem);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    say(undefined);
    try {
      const started = await post("/api/sessions", settings.values());
      run(() => showLive(started.id));
    } catch (error) {
      say((error as Error).message);
    }
  });
  show(el("h2", {}, "New session"), el("p", { class: "facts" }, "The model is fixed for the whole session."), form);
}

/** A running session: what it has said so far, then its events as they come. */
export async function showLive(id: string): Promise<void> {
  const body = await api(`/api/sessions/${encodeURIComponent(id)}`);
  const s = body.session;
  const log = el("div", { id: "live" }, ...body.exchange.map(exchangeItem));
  const message = el("textarea", { name: "text", rows: "3", cols: "80" });
  const send = el("button", { type: "submit" }, "Send");
  const interrupt = el("button", { type: "button", disabled: "" }, "Interrupt");
  const end = el("button", { type: "button" }, "End session");
  const handOff = el("button", { type: "button" }, "Hand off");
  const { problem, say } = problemLine();
  const composer = el("form", { id: "composer" }, field("Message", message), el("p", {}, send, " ", interrupt, " ", handOff, " ", end), problem);
  const where = `${s.provider ?? "?"}, ${s.model ?? "?"} in ${s.cwd ?? "?"}`;
  /** The header's facts: the status is kept up to date as the session ends. */
  const facts = el("p", { class: "facts" }, `${where}, ${s.status}`);
  /** Where the Handoff panel goes once the Handoff is ready; it stays after the session ends. */
  const handoffArea = el("div", { id: "handoff" });
  const base = `/api/sessions/${encodeURIComponent(id)}`;

  /** The allow and deny buttons of each prompt still waiting, by tool call id. */
  const prompts = new Map<string, HTMLElement>();
  const ask = (prompt: { toolCallId: string; description: string }) => {
    if (prompts.has(prompt.toolCallId)) return;
    const reply = (answer: "allow" | "deny") => async () => {
      try {
        await post(`${base}/permissions/${encodeURIComponent(prompt.toolCallId)}`, { answer });
      } catch (error) {
        say((error as Error).message);
      }
    };
    const allow = el("button", { type: "button" }, "Allow");
    const deny = el("button", { type: "button" }, "Deny");
    allow.addEventListener("click", reply("allow"));
    deny.addEventListener("click", reply("deny"));
    const buttons = el("p", { class: "answer" }, allow, " ", deny);
    prompts.set(prompt.toolCallId, buttons);
    add(el("div", { class: "item meta prompt" }, el("pre", {}, prompt.description), buttons));
  };

  /** The reply being streamed, if any. */
  let reply: HTMLPreElement | undefined;
  const add = (node: HTMLElement) => {
    log.append(node);
    node.scrollIntoView({ block: "end" });
  };
  const line = (cls: string, text: string) => add(el("div", { class: `item ${cls}` }, el("pre", {}, text)));
  const setBusy = (busy: boolean) => {
    send.disabled = busy;
    handOff.disabled = busy;
    interrupt.disabled = !busy;
  };
  /** The retry and rules choices after a drafting failure, at most one at a time. */
  const offerChoices = (failure: { reason: string; error?: string }) => {
    log.querySelector("#drafting-choices")?.remove();
    add(draftingChoices(id, failure, say));
  };

  const onEvent = (event: any) => {
    if (event.type !== "text_delta") reply = undefined;
    if (event.type === "permission_decided") {
      prompts.get(event.toolCallId)?.remove();
      prompts.delete(event.toolCallId);
    }
    switch (event.type) {
      case "stream_opened":
        // The exchange so far, as the stream opened: nothing said since the view was fetched is missed.
        log.replaceChildren(...event.exchange.map(exchangeItem));
        // A reply streaming as the page opened, not yet recorded: its next pieces add to it.
        if (event.replying) {
          reply = el("pre", {}, event.replying);
          add(el("div", { class: "item reply" }, el("div", { class: "who" }, "model"), reply));
        }
        // A prompt asked before this page opened is still waiting for its answer.
        if (event.session.permission) ask(event.session.permission);
        // A drafting failure still waiting for the developer's choice.
        if (event.session.pendingHandoff?.state === "failed") offerChoices(event.session.pendingHandoff);
        return setBusy(event.session.busy);
      case "text_delta":
        if (!reply) {
          reply = el("pre", {});
          add(el("div", { class: "item reply" }, el("div", { class: "who" }, "model"), reply));
        }
        reply.textContent += event.text;
        return;
      case "tool_call":
        return add(el("div", { class: "item tool" }, el("div", { class: "who" }, `[${event.name}]`), el("pre", {}, JSON.stringify(event.arguments))));
      case "permission_asked":
        return ask(event);
      case "tool_result":
        return add(exchangeItem({ ...event, kind: "tool_result" }));
      case "permission_decided":
        // Denied for want of an answer, the command line's words; the developer's own answer, the page's.
        return line("meta", cliLine(event) || `${event.name}: ${event.decision} (by ${event.by})`);
      case "retry":
        return line("meta", cliLine(event));
      case "turn_usage":
        return line("meta usage", cliLine(event));
      case "warning":
      case "interrupted":
        return line("warning", cliLine(event));
      case "failure":
        return line("failure", cliLine(event));
      case "turn_ended":
        return setBusy(false);
      case "handoff_drafting":
        setBusy(true);
        if (event.trigger) line("meta", `${event.trigger}: drafting a Handoff.`);
        // The drafting message, Quartermaster's and not the developer's.
        return add(exchangeItem({ kind: "user", text: event.text, requestedBy: "quartermaster", label: event.label }));
      case "handoff_not_drafted":
        if (event.reason === "interrupted") return line("warning", `no Handoff was drafted (${NO_HANDOFF.interrupted}); the session carries on.`);
        return offerChoices(event);
      case "handoff_ready":
        log.querySelector("#drafting-choices")?.remove();
        // As `qm run` says it.
        line(
          "meta",
          event.handoff.drafted === "rules"
            ? `Handoff built by fixed rules from the record${event.contextLimit ? " (the drafting request failed at the context limit)" : ""}.`
            : "Handoff drafted.",
        );
        handoffPanel(event.handoff).then(
          (panel) => {
            handoffArea.replaceChildren(panel);
            panel.scrollIntoView({ block: "start" });
          },
          (error) => say((error as Error).message),
        );
        return;
      case "handoff_started":
        // Auto-continue (ticket 06) started the next session: follow it.
        return run(() => showLive(event.startedSessionId));
      case "auto_continue_stopped":
        // Beside the Handoff's panel, which waits for the developer.
        return line("warning", event.text);
      case "session_ended":
        composer.remove();
        facts.textContent = `${where}, ended (${event.reason})`;
        return line("meta", `session ended (${event.reason})`);
    }
  };

  composer.addEventListener("submit", async (event) => {
    event.preventDefault();
    const text = message.value.trim();
    if (!text) return;
    say(undefined);
    setBusy(true);
    // Shown before it is sent, so the reply's first text lands after it.
    reply = undefined;
    const mine = el("div", { class: "item user" }, el("div", { class: "who" }, "you"), el("pre", {}, text));
    add(mine);
    try {
      await post(`/api/sessions/${encodeURIComponent(id)}/messages`, { text });
      message.value = "";
    } catch (error) {
      mine.remove();
      setBusy(false);
      say((error as Error).message);
    }
  });
  interrupt.addEventListener("click", async () => {
    try {
      await post(`${base}/interrupt`, {});
    } catch (error) {
      say((error as Error).message);
    }
  });
  handOff.addEventListener("click", async () => {
    say(undefined);
    setBusy(true);
    try {
      await post(`${base}/handoff`, {});
    } catch (error) {
      setBusy(false);
      say((error as Error).message);
    }
  });
  end.addEventListener("click", async () => {
    try {
      await post(`${base}/end`, {});
    } catch (error) {
      say((error as Error).message);
    }
  });

  show(
    el("h2", {}, `Session ${s.id}`),
    facts,
    log,
    composer,
    handoffArea,
  );

  if (s.status !== "running") {
    composer.remove();
    return;
  }
  const stop = new AbortController();
  onLeave(() => stop.abort());
  stream(`/api/sessions/${encodeURIComponent(id)}/events`, onEvent, stop.signal).catch((error) => say((error as Error).message));
}
