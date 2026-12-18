import { Type } from "@mariozechner/pi-ai";
import type { UndescribedTool } from "../tools/index.ts";

/**
 * `stage_done` (milestone thirteen, ticket 03): how the model says the running
 * workflow's stage is done. It records the claim, nothing more: the checks run
 * when the turn ends, and a gate waits for the developer. It has no way to
 * approve a gate; a claim while one waits is refused (ticket 04). Sent in full,
 * never asked about. A new session has it when its folder has workflows (or its
 * Handoff carries one); a continued session when its recorded tool set does (ADR-0006).
 */
export const STAGE_DONE = "stage_done";

export const STAGE_DONE_PARAMETERS = Type.Object({
  summary: Type.String({ description: "What the stage did, in a sentence or two." }),
});

/** Records the claim, or throws why it is refused; returns what the model is told. */
export type StageClaim = (summary: string) => string;

export function stageDoneTool(claim: () => StageClaim): UndescribedTool<typeof STAGE_DONE_PARAMETERS> {
  return {
    name: STAGE_DONE,
    readOnly: true,
    label: "Stage done",
    parameters: STAGE_DONE_PARAMETERS,
    async execute(_toolCallId, args) {
      const text = claim()(String((args as { summary?: unknown }).summary ?? ""));
      return { content: [{ type: "text", text }], details: {} };
    },
  };
}
