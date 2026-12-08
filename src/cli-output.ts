import { formatTurnUsage } from "./cost.ts";
import type { RunnerEvent } from "./events.ts";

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
    case "tool_call":
      return out(`\n[${event.name}] ${JSON.stringify(event.arguments)}\n`);
    case "permission_asked":
      return out(`${event.description}\nAllow? [y/n] `);
    case "permission_decided":
      if (event.by === "interrupt") return out("\n(interrupted: denied)\n");
      if (event.by === "end_of_input") return out("\n(no answer: denied)\n");
      return out("");
    case "tool_result":
      // The command line shows the call, not its result.
      return out("");
    case "retry":
      return err(event.text + "\n");
    case "turn_usage":
      // The first event after the reply: end the reply's line before the usage lines.
      return { out: "\n", err: formatTurnUsage(event.usage, event.total) };
    case "warning":
      return err(event.warning.text + "\n");
    case "interrupted":
      return err("qm: the turn was interrupted.\n");
    case "failure":
      return err(event.text + "\n");
    case "turn_ended":
      return out("");
  }
}

/** Print one runner event as `qm run` does. */
export function printEvent(event: RunnerEvent, out: Write, err: Write): void {
  const text = cliText(event);
  if (text.out) out(text.out);
  if (text.err) err(text.err);
}
