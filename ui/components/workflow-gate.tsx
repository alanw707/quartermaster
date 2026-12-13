/**
 * A workflow gate (milestone thirteen, ticket 04): a stage done, its checks
 * passed, waiting for the developer's approval before the next stage starts.
 * Shown above the composer, as a permission prompt is shown in the Exchange,
 * until the developer answers it here (or on the command line). Approve and
 * Reject are the only way past it: the model and a skill cannot answer it.
 */
import { useState } from "preact/hooks";

/** The gate as the core gives it (`PendingGate` in src/workflows/state.ts). */
export type GateView = { revision?: number; name: string; stage: string; index: number; of?: number; next?: string; checks?: { name: string; outcome: string }[] };

export function WorkflowGate({ gate, busy, answer }: { gate: GateView; busy: boolean; answer: (decision: "approve" | "reject") => Promise<string | undefined> }) {
  const [sending, setSending] = useState(false);
  const press = async (decision: "approve" | "reject") => {
    setSending(true);
    await answer(decision);
    setSending(false);
  };
  const place = gate.of !== undefined ? ` (${gate.index + 1} of ${gate.of})` : "";
  return (
    <div class="workflow-gate" role="group" aria-label="Workflow gate" data-workflow={gate.name} data-stage={gate.stage}>
      <p class="gate-question">
        {`Workflow "${gate.name}": stage "${gate.stage}"${place} is done and waits for your approval.`}
        {gate.next !== undefined ? ` Approving starts stage "${gate.next}".` : ""}
      </p>
      {gate.checks && gate.checks.length > 0 && (
        <p class="gate-checks">{`Its checks: ${gate.checks.map((check) => `${check.name} ${check.outcome}`).join(", ")}.`}</p>
      )}
      <div class="answer">
        <button type="button" class="approve" disabled={busy || sending} title={busy ? "Available when the turn ends" : undefined} onClick={() => press("approve")}>
          Approve
        </button>
        <button type="button" class="reject" disabled={busy || sending} onClick={() => press("reject")}>
          Reject
        </button>
      </div>
    </div>
  );
}
