import { formatTurnUsage } from "./cost.ts";
import type { RunnerEvent } from "./events.ts";

type Write = (text: string) => void;

/**
 * The command line's view of a session: each runner event as the text `qm run`
 * prints. The reply, tool calls and permission prompts go to stdout; usage,
 * warnings and failure lines go to stderr, so stdout carries the conversation
 * and nothing else.
 */
export function printEvent(event: RunnerEvent, out: Write, err: Write): void {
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
      return;
    case "tool_result":
      // The command line shows the call, not its result.
      return;
    case "retry":
      return err(event.text + "\n");
    case "turn_usage":
      // The first event after the reply: end the reply's line before the usage lines.
      out("\n");
      return err(formatTurnUsage(event.usage, event.total));
    case "warning":
      return err(event.warning.text + "\n");
    case "interrupted":
      return err("qm: the turn was interrupted.\n");
    case "failure":
      return err(event.text + "\n");
    case "turn_ended":
      return;
  }
}
