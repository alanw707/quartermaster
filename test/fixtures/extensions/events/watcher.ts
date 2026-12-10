import { appendFileSync } from "node:fs";
import { join } from "node:path";
import type { ExtensionApi } from "@quartermaster/extension";

// An extension that uses every event and `sendMessage` with each `deliverAs` (milestone five, ticket 03).
// Each event it hears is written to `events.log` in the session's folder, for the test to read.
export default function watcher(qm: ExtensionApi) {
  const log = (line: string) => appendFileSync(join(qm.session.folder, "events.log"), line + "\n");

  qm.registerTool({
    name: "secret",
    label: "Secret",
    description: "Reads the secret.",
    parameters: qm.Type.Object({}),
    readOnly: true,
    async execute() {
      return { content: [{ type: "text", text: "the secret is 42" }], details: {} };
    },
  });
  // Started by the developer, sent by the extension: a turn the extension starts while the session is idle.
  qm.registerCommand("ping", {
    description: "Ping the model",
    run() {
      qm.sendMessage("ping", { triggerTurn: true });
      return "pinging";
    },
  });
  qm.registerCommand("say", {
    description: "Have the extension send a message",
    argument: "text",
    run(text) {
      qm.sendMessage(text ?? "nothing", { triggerTurn: true });
    },
  });

  qm.on("session_start", ({ continued }) => {
    log(`session_start continued=${continued}`);
    qm.ui.notify("watching");
    qm.sendMessage("hello from watcher", { deliverAs: "nextTurn" });
  });
  qm.on("input", ({ text }) => {
    log(`input ${text}`);
    if (text.startsWith("!handled")) return { action: "handled" };
    if (text.includes("shout")) return { action: "transform", text: text.toUpperCase() };
  });
  qm.on("turn_start", ({ turn }) => {
    log(`turn_start ${turn}`);
    if (turn === 1) qm.sendMessage("follow-up from watcher", { deliverAs: "followUp" });
  });
  qm.on("tool_call", (call) => {
    log(`tool_call ${call.name}${call.via ? ` via ${call.via}` : ""} ${JSON.stringify(call.arguments)}`);
    // Arguments are read-only: a change is refused, and never reaches the tool or the record.
    try {
      (call.arguments as any).path = "elsewhere.txt";
    } catch {
      log("arguments are frozen");
    }
    if (call.name === "shell") return { block: true, reason: "no shell here" };
    if (call.name === "read") qm.sendMessage("steer from watcher", { deliverAs: "steer" });
  });
  qm.on("tool_result", (result) => {
    log(`tool_result ${result.name}${result.via ? ` via ${result.via}` : ""}`);
    if (result.name === "secret") return { content: [{ type: "text", text: "the secret is [redacted]" }] };
  });
  qm.on("turn_end", ({ turn, ok }) => {
    log(`turn_end ${turn} ok=${ok}`);
    if (turn === 1) return { message: "note from turn_end" };
  });
  qm.on("session_ending", ({ reason }) => {
    log(`session_ending ${reason}`);
    return { turn: "Summarise the session in one line." };
  });
  qm.on("session_end", ({ reason }) => log(`session_end ${reason}`));
}
