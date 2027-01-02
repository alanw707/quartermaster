import { formatTurnUsage } from "./cost.ts";
import { budgetAmount } from "./budgets.ts";
import type { RunnerEvent } from "./events.ts";
import type { RuleUse } from "./permissions.ts";
import { switchedText } from "./model-switch.ts";
import { checkRunWords } from "./checks/events.ts";
import { setupWords } from "./worktree-setup.ts";
import { checksReportedWords } from "./checks/notice.ts";
import { gateWords, stageWords } from "./workflows/state.ts";

/** A rule as the command line names it: `shell commands starting with "bun test"`, or `every write call`. */
export function describeRule(rule: Pick<RuleUse, "tool" | "prefix">): string {
  return rule.prefix !== undefined ? `${rule.tool} commands starting with "${rule.prefix}"` : `every ${rule.tool} call`;
}

type Write = (text: string) => void;

/** What `qm run` prints for one event: `out` on stdout, then `err` on stderr; an empty string prints nothing. */
export type CliText = { out: string; err: string };

/**
 * The command line's view of a session: each runner event as the text `qm run`
 * prints. The reply, tool calls and permission prompts go to stdout; usage,
 * warnings and failure lines go to stderr, so stdout carries the exchange
 * and nothing else. `qm serve` sends the same text with each streamed event,
 * so the app shows the command line's words without repeating them.
 */
export function cliText(event: RunnerEvent): CliText {
  const out = (text: string): CliText => ({ out: text, err: "" });
  const err = (text: string): CliText => ({ out: "", err: text });
  switch (event.type) {
    case "text_delta":
      return out(event.text);
    // Thinking stays off stdout, which carries the exchange: only how long it took, on stderr (ADR-0017).
    case "thinking_start":
    case "thinking_delta":
      return out("");
    case "thinking_end":
      return err(`(thought for ${Math.max(1, Math.round(event.ms / 1000))}s)\n`);
    case "tool_call":
      // A `use_tool` call shows as the tool it calls, with that tool's arguments (ticket 02).
      if (event.inner) return out(`\n[${event.inner} via use_tool] ${JSON.stringify((event.arguments as { arguments?: unknown } | undefined)?.arguments)}\n`);
      return out(`\n[${event.name}] ${JSON.stringify(event.arguments)}\n`);
    case "permission_asked":
      if (event.once) return err(`\n${event.description}\n> `);
      if (event.name === "baseline") return out(asks(event.worker) + event.description + "\nRun baseline? [y]es · [n]o ");
      // A worker's prompt, routed to its chief (milestone ten, ticket 03), says whose it is.
      return out(`${asks(event.worker)}${event.description}\nAllow? [y]es · [n]o · [a]lways `);
    case "permission_prefix_asked":
      return out(`${asks(event.worker)}${event.problem ? `That prefix ${event.problem}.\n` : ""}Always allow commands starting with (Enter for "${event.proposal}"): `);
    case "permission_decided":
      // Blocked by an extension's `tool_call` handler (ticket 03): the model is told why, and so is the developer.
      if (event.how === "access") return out(`(read-only job: ${event.inner ?? event.name} refused)\n`);
      if (event.how === "extension") return err(`[${event.by}] blocked ${event.inner ?? event.name}: ${event.reason}\n`);
      if (event.by === "interrupt") return out("\n(interrupted: denied)\n");
      if (event.by === "end_of_input") return out("\n(no answer: denied)\n");
      if (event.saved) return out(`(always allowed from now on: ${describeRule(event.saved)}, saved in ${event.saved.file})\n`);
      if (event.notSaved) return out(`(allowed, but the rule was not saved: ${event.notSaved})\n`);
      return out("");
    case "phase_changed":
    case "background_jobs":
    case "worker_activity":
      return out("");
    case "worker_started":
      return err(`qm: worker ${event.job} started (${event.workerId}, ${event.provider}/${event.model}${event.worktree ? `, in its worktree ${event.worktree.path} on ${event.worktree.branch}` : ", read-only"}).\n`);
    case "worker_ended":
      return err(`qm: worker ${event.job} ${workerEndWords(event.outcome, event.stopped)} (${event.workerId}).\n`);
    case "tool_result":
      // The command line shows the call, not its result.
      return out("");
    case "turn_started":
    case "tool_output":
    case "usage_progress":
      return out("");
    case "retry":
      return err(event.text + "\n");
    case "turn_usage":
      // The first event after the reply: end the reply's line before the usage lines.
      return { out: "\n", err: formatTurnUsage(event.usage, event.total) };
    case "warning":
      return err(event.warning.text + "\n");
    case "interrupted":
      return err(`qm: the turn was interrupted.\n${returnedText(event.queue)}`);
    case "queue_changed":
      // The app shows the queue; the command line says only what it did with a line.
      return out("");
    case "message_delivered":
      // An extension's message is labelled with its name (ticket 03); the developer's own queued line is said back.
      // One for the next turn was said when it was sent (`message_waiting`).
      if (event.delivery === "nextTurn") return out("");
      if (event.by !== undefined) return err(`[${event.by}] message (${event.delivery === "steer" ? "steer" : "follow-up"}): ${event.text}\n`);
      return err(`qm: ${event.delivery === "steer" ? "steering" : "follow-up"}: ${event.text}\n`);
    case "message_waiting":
      return err(`[${event.by}] message for the next turn: ${event.text}\n`);
    case "input_handled":
      return err(`[${event.by}] handled the message; nothing was sent.\n`);
    case "failure":
      return err(event.text + "\n");
    case "dialog_asked":
      // `qm run` asks on the terminal itself (dialog-cli.ts).
      return out("");
    case "dialog_answered":
      // A dialog the session's end answered says so.
      return out(event.ended ? "\n(no answer: the session ended)\n" : "");
    case "notified":
      return err(`[${event.by}] ${event.level === "info" ? "" : `${event.level}: `}${event.message}\n`);
    case "turn_ended":
      return event.returned ? err(returnedText(event.returned)) : out("");
    case "head_moved":
      // Ticket 04: what the model is told before the developer's message, said on stderr as the other notes are.
      return err(`qm: ${event.text}\n`);
    case "model_changed":
      // ADR-0018: said on stderr, as the record's other notes are; the next request goes to the new model.
      return err(`qm: ${switchedText(event)}.
`);
    // Milestone nine: the checks, between turns, on stderr as the other notes are.
    case "checks_started":
      if (event.names.length === 0) return err('qm: no checks are configured: name them under "checks" in .quartermaster/config.json.\n');
      return err(`qm: running ${event.baseline ? "the baseline and " : ""}${event.names.length === 1 ? "1 check" : `${event.names.length} checks`} (Ctrl+C stops them).\n`);
    case "check_run":
      return err(`qm: ${checkRunWords(event)}\n`);
    case "worktree_setup":
      return err(`qm: ${setupWords(event)}\n`);
    case "checks_reported":
      // Ticket 03: the verdict told to the model before the developer's message, said in one line.
      return err(`qm: ${checksReportedWords(event.verdict)}.\n`);
    // Milestone twelve, ticket 03: a budget reached pauses the tree; the chief's client is asked on stdout, as a permission prompt is.
    case "budget_reached":
      return err(`qm: ${event.text}\n`);
    case "budget_asked":
      if (event.hard) return out(`\n${event.text}\nEnter a raise in ${event.unit} (suggested ${event.suggested}), or press Enter to stop. `);
      return out(`\n${event.text}\nRaise it by how much (Enter for ${event.suggested}, s to stop)? `);
    case "budget_decided":
      return out(event.decision === "raise" ? `(budget raised by ${budgetAmount(event.by ?? 0, event)} to ${budgetAmount(event.limit, event)})\n` : "(stopped at the budget)\n");
    case "budget_stopped":
      return err(`qm: ${event.text}\n`);
    case "checks_ended":
      if (event.checks.length === 0) return out("");
      return err(event.verified ? "qm: verified.\n" : `qm: not verified: ${event.whyNot.join("; ")}.\n`);
    // Milestone thirteen: a workflow's stages and gates, on stderr as the other notes are. `qm run` asks a gate itself.
    case "workflow_stage":
      return err(`qm: ${stageWords(event)}.\n`);
    case "workflow_gate":
      return err(`qm: ${gateWords(event)}.\n`);
    case "browser_action":
      // A refusal and a crash are said; every other action shows as its tool call.
      if (event.refused) return err(`qm: the browser was refused ${event.url ?? "a page"}: not an approved origin.\n`);
      if (event.action === "navigation" && event.error) return err(`qm: the browser: ${event.error}\n`);
      if (event.screenshot) return err(`qm: screenshot saved: ${event.screenshot.path}\n`);
      return out("");
  }
}

/** "Worker 2 asks: ": the label on a routed prompt; nothing for the chief's own. */
export function asks(worker: { job: number } | undefined): string {
  return worker ? `Worker ${worker.job} asks: ` : "";
}

/** How a worker ended, in a few words. */
function workerEndWords(outcome: "reported" | "stopped" | "cancelled" | "failed", stopped?: string): string {
  if (outcome === "stopped") return `was stopped at ${stopped === "context" ? "its Handoff threshold" : stopped === "budget" ? "the budget" : `its ${stopped} limit`} and reported`;
  if (outcome === "cancelled") return "was cancelled; its worktree and record are kept";
  if (outcome === "failed") return "ended without a full report";
  return "reported";
}

/** The queued lines a turn never took, said back so nothing typed is lost (ticket 05). */
function returnedText(queue: readonly { text: string }[]): string {
  return queue.map((item) => `qm: not sent: ${item.text}\n`).join("");
}

/** Print one runner event as `qm run` does. */
export function printEvent(event: RunnerEvent, out: Write, err: Write): void {
  const text = cliText(event);
  if (text.out) out(text.out);
  if (text.err) err(text.err);
}
