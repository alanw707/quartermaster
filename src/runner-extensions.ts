import type { EndReason } from "./events.ts";
import type { DeliverAs, EndingTurn, ExtensionEventName, SendOptions } from "./extension-events.ts";
import { applyProposal, decisionFields, refreshIndex, type Proposal, type ProposalDraft } from "./proposals.ts";
import type { WrittenByQuartermaster } from "./session-options.ts";
import { askSuggestion, suggestionCharacters, suggestionIn, suggestionPrompt, SUGGESTION } from "./suggest.ts";
import { type RunnerContext } from "./runner-contract.ts";

/**
 * The message the developer is likely to send next (ADR-0033), between turns only; undefined when none is
 * clear, a budget stops it or the session goes on meanwhile. Recorded, with its cost, as a `suggestion`.
 */
export async function suggest(this: RunnerContext): Promise<string | undefined> {
  if (this.current || this.ended || this.chatOnly || this.suggesting) return undefined;
  const prompt = suggestionPrompt(this.messages);
  if (!prompt) return undefined;
  const stop = new AbortController();
  const done = this.askForSuggestion(prompt, stop.signal);
  this.suggesting = { stop, done: done.catch(() => {}) };
  try {
    return await done;
  } finally {
    this.suggesting = undefined;
  }
}

export async function askForSuggestion(this: RunnerContext, prompt: string, signal: AbortSignal): Promise<string | undefined> {
  this.admission.startTurn();
  if (!(await this.admission.admitRequest(signal))) return undefined;
  this.meter.startTurn(this.messages);
  this.aside = SUGGESTION;
  try {
    const message = await this.responses.within(() => askSuggestion(this.connection, prompt, signal));
    await this.responses.settled();
    const sentCharacters = suggestionCharacters(prompt);
    const charge = this.meter.observeAside(sentCharacters, message);
    const text = suggestionIn(message);
    this.record.append("suggestion", { ...(text ? { text } : {}), sentCharacters, message });
    this.admission.replyRecorded(message);
    if (charge) this.admission.charge(charge);
    return signal.aborted ? undefined : text;
  } finally {
    this.aside = undefined;
    const usage = this.meter.endTurn(SUGGESTION);
    if (usage.requests > 0) this.record.append("turn_usage", { ...usage, logicalTurn: this.turns });
  }
}

/** Stop a suggestion being asked for, and wait until it is recorded. */
export async function dropSuggestion(this: RunnerContext): Promise<void> {
  this.suggesting?.stop.abort();
  await this.suggesting?.done;
}

/**
 * A tool's result through the extensions' `tool_result` handlers (ticket 03); undefined when none
 * changed it. A `use_tool` call's handlers see the inner tool, by its name and arguments.
 */
export async function changeResult(this: RunnerContext, toolCallId: string, name: string, args: unknown, result: { content: any[] }, isError: boolean) {
  if (!this.extensions.events.handles("tool_result")) return undefined;
  const inner = this.recorder.innerName(toolCallId);
  const call = inner
    ? { toolCallId, name: inner, arguments: (args as { arguments?: unknown } | undefined)?.arguments, via: "use_tool" as const }
    : { toolCallId, name, arguments: args };
  const changed = await this.extensions.events.toolResult(call, { content: result.content, isError });
  if (changed.changedBy.length === 0) return undefined;
  this.recorder.resultChanged(toolCallId, changed.changedBy);
  return changed;
}

/**
 * An extension's `sendMessage` (ticket 03; ADR-0013). While a turn of the developer's runs, a steer or
 * follow-up joins its queue (ticket 05), recorded when the loop takes it. Otherwise (no turn running,
 * a drafting turn, a turn that has stopped taking messages, or `nextTurn`) it waits for the next turn,
 * which sends it before the developer's message; with `triggerTurn` and no turn running, that turn
 * starts now. Either way it is recorded as a `user_message` `by` the extension, as it is sent.
 */
export function sendMessage(this: RunnerContext, by: string, text: string, options: SendOptions): void {
  if (this.ended) throw new Error(`the extension "${by}" sent a message after the session ended`);
  const deliverAs = options.deliverAs ?? (this.current ? "steer" : "nextTurn");
  if (deliverAs !== "nextTurn" && this.current && this.queue.open) {
    this.queue.add(text, deliverAs, by);
    return;
  }
  this.waiting.push({ by, text, ...(options.prompt ? { prompt: options.prompt } : {}) });
  this.emit({ type: "message_waiting", by, text });
  if (options.triggerTurn && !this.current && !this.turnAsked) {
    this.turnAsked = true;
    const start = this.options.startTurn ?? ((run) => void run());
    start(() => {
      this.turnAsked = false;
      // A turn that started meanwhile, or the session's end, leaves the messages for the next turn.
      if (this.ended || this.current || this.waiting.length === 0) return Promise.resolve(true);
      return this.run(this.takeWaiting());
    });
  }
}

/** An extension's handler failed: a recorded warning naming the extension (ticket 03), and the session goes on. */
export function extensionWarning(this: RunnerContext, by: string, event: ExtensionEventName, problem: string): void {
  const warning = { kind: "extension" as const, by, event, text: `qm: the extension "${by}": its ${event} handler ${problem}; the session goes on.` };
  this.record.append("warning", warning);
  this.emit({ type: "warning", warning });
}

/**
 * Before the session ends (ticket 03): each extension whose `session_ending` handler asks for it gets
 * one more turn, sending the prompt it gave, recorded `by` it. A client calls this before `end`,
 * when the developer ends the session (not for an interrupt). A Handoff calls `handoffEnding` instead (ticket 10).
 * A handler's `reply` is given its turn's reply once recorded.
 */
export async function ending(this: RunnerContext, reason: EndReason): Promise<void> {
  if (this.ended || !this.extensions.events.handles("session_ending")) return;
  for (const { by, result } of await this.extensions.events.run("session_ending", () => ({ reason }))) {
    if (this.ended) return;
    this.waiting.push({ by, text: result.turn, ...(result.prompt ? { prompt: result.prompt } : {}) });
    const ok = await this.run(this.takeWaiting());
    // Its reply goes back to the extension (ticket 10), once recorded; not after a failure or Ctrl+C.
    if (ok && !this.interruptedLast && result.reply) this.replyTo(by, result.reply, this.lastReply() ?? "");
  }
}

/**
 * Before a Handoff is drafted (ticket 10): each extension whose `session_ending` handler, told
 * `reason: "handoff"`, asks for a turn adds its prompt to the drafting instruction instead. Returns
 * the messages those handlers sent meanwhile (sent first in the drafting turn, recorded `by` them),
 * and what each added. Messages sent earlier for the next turn are left waiting: a Handoff drops them.
 */
export async function handoffEnding(this: RunnerContext): Promise<{ before: { text: string; fields: Record<string, unknown> }[]; added: (EndingTurn & { by: string })[] }> {
  if (this.ended || !this.extensions.events.handles("session_ending")) return { before: [], added: [] };
  const already = this.waiting.length;
  const results = await this.extensions.events.run("session_ending", () => ({ reason: "handoff" }));
  const sent = this.waiting.splice(already);
  return {
    before: sent.map(({ by, text, prompt }) => ({ text, fields: { by, delivery: "nextTurn" satisfies DeliverAs, ...(prompt ? { prompt } : {}) } })),
    added: results.map(({ by, result }) => ({ by, ...result })),
  };
}

/** A Handoff's drafting turn (handoff.ts): `prompts` are sent in order, the last carrying the marker. */
export function draft(this: RunnerContext, prompts: { text: string; fields: Record<string, unknown> }[], marker: WrittenByQuartermaster): Promise<boolean> {
  this.phases.draft(true);
  return this.run(prompts, marker).finally(() => {
    this.phases.draft(false);
    this.tellPhase();
  });
}

/** Hand an extension the reply to its turn; what it returns, when text, is what is left (a Handoff's part). One that throws is a warning. */
export function replyTo(this: RunnerContext, by: string, reply: (text: string) => string | void, text: string): string {
  try {
    const rest = reply(text);
    return typeof rest === "string" ? rest : text;
  } catch (error) {
    this.extensionWarning(by, "session_ending", `threw when given its turn's reply: ${error instanceof Error ? error.message : String(error)}`);
    return text;
  }
}

/**
 * Record an extension's Improvement Proposals (ticket 10), each as an `improvement_proposal`
 * `by` it, numbered `p1`, `p2`, ... in the session. With `retro.autoApply` and integrity off, each is accepted at
 * once: its file written and a `proposal_decision` `by: "autoApply"` recorded; one that cannot be
 * applied is left waiting, with a warning.
 */
export function propose(this: RunnerContext, by: string, drafts: readonly ProposalDraft[]): Proposal[] {
  if (this.ended) throw new Error(`the extension "${by}" proposed after the session ended`);
  const recorded = drafts.map((draft) => {
    const proposal: Proposal = { id: `p${++this.proposalCount}`, by, ...draft };
    this.record.append("improvement_proposal", proposal);
    return proposal;
  });
  if (this.settings.settings.retro.autoApply && !this.settings.settings.memory.integrity && recorded.length > 0) {
    for (const proposal of recorded) {
      try {
        const written = applyProposal(proposal);
        this.record.append("proposal_decision", decisionFields(proposal, "accepted", "autoApply", undefined, written));
      } catch (error) {
        const warning = { kind: "extension" as const, by, text: `qm: proposal ${proposal.id} could not be applied (retro.autoApply): ${(error as Error).message}` };
        this.record.append("warning", warning);
        this.emit({ type: "warning", warning });
      }
    }
    refreshIndex(this.cwd);
  }
  return recorded;
}
