import { PermissionPrompt } from "../components/permission-prompt.tsx";
import { BudgetPrompt } from "../components/budget-prompt.tsx";
import { WorkflowGate } from "../components/workflow-gate.tsx";
import { DialogModal } from "../components/dialog.tsx";
import type { SessionDetail } from "../../src/serve/sessions-api.ts";
import { useEffect, useState } from "preact/hooks";
import { api } from "../api.ts";
import { messageOf } from "../format.ts";
import { conversationList, listed, type ListEntry } from "../state/session-list.ts";
import { openSessions, LiveSession } from "../state/sessions.ts";

export function useQuestionOwner(first: ListEntry | undefined, setOpenError: (message: string) => void) {
  const tabs = openSessions.value;
  const [observer, observe] = useState<LiveSession>();
  const ownerTab = first && tabs.get(first.id);
  useEffect(() => {
    if (!first || ownerTab) return;
    setOpenError("");
    // Waiting workers may belong to an earlier segment of this conversation.
    // Subscribe without opening another tab or changing the active draft.
    const controller = new AbortController();
    let owner: LiveSession | undefined;
    api<SessionDetail>("/api/sessions/" + encodeURIComponent(first.id), { signal: controller.signal }).then(body => {
      if (controller.signal.aborted) return;
      owner = new LiveSession(first.id, body);
      if (owner.running) owner.follow();
      observe(owner);
    }, e => { if (!controller.signal.aborted) setOpenError(messageOf(e)); });
    return () => { controller.abort(); owner?.close(); observe(undefined); };
  }, [first?.id, ownerTab]);
  const promptOwner = ownerTab ?? (observer?.id === first?.id ? observer : undefined);
  return promptOwner;
}

export function WorkerDecision({ session, promptOwner, onAnswer }: { session: LiveSession; promptOwner: LiveSession; onAnswer?: (message: string) => void }) {
  const question = promptOwner.entries.value.find(entry => (entry.kind === "prompt" || entry.kind === "budget") && entry.waiting.value);
  const gate = promptOwner.gate.value;
  const dialog = promptOwner.dialogs.value[0];
  const asker = question?.kind === "prompt" && question.prompt.worker?.id || promptOwner.id;
  const asking = conversationList.value.find(row => row.id === asker) ?? listed.value.find(row => row.id === asker);
  const subject = asking?.title || asking?.route?.name || (question?.kind === "prompt" && question.prompt.worker ? "Job " + question.prompt.worker.job : "Current conversation");
  return <>
    {promptOwner !== session && promptOwner.problem.value && <p role="alert">{promptOwner.problem.value}</p>}
    {(question || gate || dialog) && <strong class="cc-question">Decision for {subject}{asking?.cwd && promptOwner !== session && " · " + asking.cwd}</strong>}
    {question?.kind === "prompt" ? <PermissionPrompt key={promptOwner.id + question.prompt.toolCallId} prompt={question.prompt} waiting={question.waiting.value}
      answer={(answer, prefix, desktopAnswer) => promptOwner.answer(question.prompt.toolCallId, answer, prefix,
        () => onAnswer?.(subject + " · " + (answer === "deny" ? "Denied" : answer === "always" ? "Always allowed" : "Allowed once")), desktopAnswer)} /> :
      question?.kind === "budget" ? <BudgetPrompt question={question.question} waiting={question.waiting.value}
        answer={answer => promptOwner.answerBudget(answer, () => onAnswer?.(subject + " · " + (answer === "stop" ? "Stopped at budget" : "Budget raised")))} /> :
      gate ? <WorkflowGate gate={gate} busy={promptOwner.busy.value} answer={decision => promptOwner.answerGate(gate.stage, decision)} /> :
      dialog && <DialogModal key={dialog.dialogId} dialog={dialog} answer={answer => promptOwner.answerDialog(dialog.dialogId, answer)} />}
  </>;
}

export function InheritedDecision({ session }: { session: LiveSession }) {
  const [error, setError] = useState("");
  const previous = session.session.autoFrom;
  const waiting = previous ? listed.value.find(e => e.id === previous && e.live?.status === "waiting") : undefined;
  const owner = useQuestionOwner(waiting, setError);
  if (!waiting) return null;
  if (error) return <p role="alert">{error}</p>;
  return owner ? <WorkerDecision session={session} promptOwner={owner} /> : null;
}
