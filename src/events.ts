import type { SessionTotal, Tokens, TurnUsage } from "./cost.ts";
import type { SwitchReason } from "./model-roles.ts";
import type { BudgetScope } from "./budgets.ts";
import type { PermissionDecision } from "./permissions.ts";
import type { Warning } from "./warnings.ts";
import type { PreviousContent } from "./tools/previous.ts";
import type { QueuedMessage, QueueKind } from "./queue.ts";
import type { AnsweredDialog, AskedDialog, NotifyLevel } from "./dialog-types.ts";
import type { SessionPhase, WorkerLabel } from "./phase-types.ts";
import type { WorkerStop } from "./workers/jobs.ts";
export type { WorkerLabel } from "./phase-types.ts";
export type { WorkerStop } from "./workers/jobs.ts";
import type { CheckRun } from "./checks/events.ts";
import type { CheckOutcome, FailingTests } from "./checks/verdict.ts";
import type { ReportedVerdict } from "./checks/notice.ts";
import type { GateFields, StageFields } from "./workflows/state.ts";
import type { BackgroundJob } from "./job-display.ts";
import type { BrowserActionFields } from "./browser/tool.ts";

/**
 * What the session runner has to say while a turn runs. The runner prints
 * nothing itself: it hands each of these to its client's listener. The
 * command line turns them into text (`printEvent` in cli-output.ts); `qm serve`
 * sends them to the app as they are, so every field is plain JSON.
 */
export type RunnerEvent =
  | { type: "background_jobs"; jobs: import("./tools/job.ts").JobStatus[] }
  /** Where the session stands changed (`Session.phase`): told to the client after the event that moved it, never recorded. */
  | { type: "phase_changed"; phase: SessionPhase }
  | { type: "worker_activity"; workerId: string; activity: import("./workers/running.ts").WorkerActivity }
  /**
   * A workflow stage moved (milestone thirteen), as the record's `workflow_stage` holds it: started, claimed done,
   * its checks failed, waiting at its gate (`approval: "pending"`), done, or stopped.
   */
  | ({ type: "workflow_stage" } & StageFields)
  /** The developer answered a gate (ticket 04), as the record's `workflow_gate` holds it. */
  | ({ type: "workflow_gate" } & GateFields)
  /** A piece of the reply as it streams. */
  | { type: "text_delta"; text: string }
  /**
   * The model's thinking (ADR-0017): it began, a piece of its readable summary streamed, it ended after `ms`.
   * A provider that sends thinking encrypted sends a start and an end with no pieces between.
   */
  | { type: "thinking_start" }
  | { type: "thinking_delta"; text: string }
  | { type: "thinking_end"; ms: number }
  /**
   * The model called a tool. Sent after the call is recorded and before it is checked or run.
   * For `write`, `previous` is what the file held before (tools/previous.ts), as the record's `tool_call` has it.
   * For a `use_tool` call, `inner` is the tool it calls (lookup.ts), as the record has it; `arguments` are `use_tool`'s own.
   */
  | { type: "tool_call"; toolCallId: string; name: string; inner?: string; arguments: unknown; skillName?: string; previous?: PreviousContent }
  /**
   * The developer is being asked about a call. `description` is the whole of what will be written or run; `previous` as on `tool_call`.
   * For a shell call, `proposal` is the prefix an "always" answer saves unless another is given (`proposePrefix`). The answer comes through the client's `readAnswer`.
   * For a `use_tool` call, the inner tool is what is asked about: `inner` names it, and `arguments` are its arguments.
   * `worker`: a Worker's prompt, routed to its chief (milestone ten, ticket 03): the chief's client asks it, labelled.
   */
  | { type: "permission_asked"; toolCallId: string; name: string; inner?: string; arguments: unknown; description: string; previous?: PreviousContent; proposal?: string; worker?: WorkerLabel; once?: true }
  /**
   * After "always" on a shell call: the prefix of the rule to save is asked for. `proposal` is taken
   * when the answer is empty; `problem` says why a prefix typed before will not do.
   */
  | { type: "permission_prefix_asked"; toolCallId: string; name: string; inner?: string; proposal: string; problem?: string; worker?: WorkerLabel }
  /** How a call was decided, as written to the record: every call, a read-only one included. `inner` as on `tool_call`. */
  | ({ type: "permission_decided"; toolCallId: string; name: string; inner?: string; worker?: WorkerLabel } & (PermissionDecision | ExtensionBlock | AccessBlock))
  /**
   * A `delegate` call started a Worker (milestone ten, ticket 03): told to the chief's client, never recorded in the
   * chief's record (the worker's own record says where it came from). `worktree`: a writing job's.
   */
  | { type: "worker_started"; review?: { workerId: string; revision: string }; route?: import("./workers/list-facts.ts").WorkerRoute; toolCallId: string; job: number; workerId: string; provider: string; model: string; access: "read" | "write"; worktree?: { path: string; branch: string; startHead: string } }
  /**
   * A Worker ended (tickets 04 and 05): `reported` when its loop stopped by itself, `stopped` by a limit
   * (`stopped` says which), `cancelled` by the developer, `failed` when its turn failed or was interrupted.
   */
  | { type: "worker_ended"; toolCallId: string; job: number; workerId: string; outcome: "reported" | "stopped" | "cancelled" | "failed"; stopped?: WorkerStop }
  /** A tool call's result, as recorded and sent back to the model; `text` is its text parts joined. The command line prints nothing for it. */
  | { type: "tool_result"; toolCallId: string; name: string; inner?: string; text: string; isError: boolean; backgroundJob?: BackgroundJob }
  /** The latest output of a tool still running (the shell's), replacing any sent before. Not in the record; the command line prints nothing for it. */
  | { type: "tool_output"; toolCallId: string; text: string }
  /** A failed request is being sent again. `text` is the line the command line prints. */
  | { type: "retry"; text: string }
  /**
   * The running turn's tokens so far and how full the context is, after each response the
   * meter has read (milestone six, the Working Line). Not in the record: the record's
   * `turn_usage` stays what the turn used. The command line prints nothing for it.
   */
  | { type: "usage_progress"; turn: Tokens; context: { tokens: number; limit: number | null; countedLocally?: boolean } }
  /** The turn's tokens and cost (the record's `turn_usage`), and the session's total so far. */
  | { type: "turn_usage"; usage: TurnUsage; total: SessionTotal }
  /** A warning about the turn, as written to the record; `warning.text` is the line printed. */
  | { type: "warning"; warning: Warning }
  /** The turn was stopped by an interrupt. `queue`: the messages still queued, handed back (ticket 05), oldest first. */
  | { type: "interrupted"; turn: number; queue: QueuedMessage[] }
  /** The messages queued for the running turn changed: queued, edited, removed, taken or handed back (ticket 05). */
  | { type: "queue_changed"; items: QueuedMessage[] }
  /** The loop took a queued message: it is recorded as a `user_message` with this `delivery`, and goes in the next request. */
  | { type: "message_delivered"; image?: QueuedMessage["image"]; images?: QueuedMessage["images"]; text: string; delivery: QueueKind | "nextTurn"; by?: string }
  /**
   * A message an extension sent (`sendMessage`, ticket 03) that waits for the next turn: it is recorded
   * when that turn sends it, before the developer's message. Steers and follow-ups for a running turn
   * are told as `queue_changed` instead.
   */
  | { type: "message_waiting"; by: string; text: string }
  /** An extension's `input` handler handled the developer's message (ticket 03): nothing was sent or recorded. */
  | { type: "input_handled"; by: string; text: string }
  /**
   * The session switched provider, model, thinking level or context window (ADR-0018), as its record's
   * `model_changed` holds it; it takes effect from the next request. `contextLimit` left out: the price table's.
   */
  | {
      type: "model_changed";
      provider: string;
      model: string;
      wire: string;
      thinking: string;
      contextLimit?: { tokens: number; source: string };
      /** Why (milestone twelve, ADR-0026): the developer's pick, a role, a fallback after a rate limit or overload. */
      reason: SwitchReason;
      /** Not recorded: what the new model offers to switch to, for the app's menu. */
      thinkingLevels: string[];
      contextWindows: { tokens: number; source: string }[];
    }
  /** The turn ended in an error. `text` is the line the command line prints, "qm: " included. */
  | { type: "failure"; text: string }
  /** An extension asks the developer something (dialogs.ts); the answer comes through `Dialogs.answer`. */
  | ({ type: "dialog_asked" } & AskedDialog)
  /** A dialog answered, or ended unanswered by the session's end (`ended`), as written to the record. */
  | ({ type: "dialog_answered" } & AnsweredDialog)
  /** An extension's `ui.notify`, as written to the record: nothing is asked. */
  | { type: "notified"; by: string; message: string; level: NotifyLevel }
  /** A turn began: the first event of the turn, after `handoff_drafting` when the turn drafts a Handoff. The command line prints nothing for it. */
  | { type: "turn_started"; turn: number }
  /**
   * HEAD moved since the model was last told (milestone eight, ticket 04), told at the turn's start, after `turn_started`.
   * `text` is the notice sent to the model before the developer's message, recorded `by: "quartermaster"`.
   */
  | { type: "head_moved"; from: string; to: string; commits: { sha: string; subject: string }[]; text: string }
  /**
   * The turn is over; always the turn's last event. `returned`: messages still queued when a turn
   * ended without an interrupt (a failed request), handed back as an interrupt hands them back.
   */
  | { type: "turn_ended"; turn: number; ok: boolean; interrupted: boolean; returned?: QueuedMessage[] }
  /**
   * The checks began to run between turns (milestone nine, ADR-0022): `/verify`, the Verify button, or the
   * baseline before the first turn (`baseline`), or at the end of a turn that changed files (`afterTurn`, ticket 03,
   * before its `turn_ended`). Each is asked about as a shell call would be.
   */
  | { type: "checks_started"; names: string[]; baseline: boolean; afterTurn?: true }
  /** One check's result, as recorded in `check_run`. */
  | ({ type: "check_run" } & CheckRun)
  /** A new worktree's setup (`worktrees.setup`), before the baseline, as recorded in `worktree_setup`. */
  | ({ type: "worktree_setup" } & import("./worktree-setup.ts").WorktreeSetupRun)
  /**
   * The checks' results are told to the model (ticket 03, `checks.tellModel`), at a turn's start after `turn_started`
   * (and any `head_moved`): `text` is the notice sent before the developer's message, recorded `by: "quartermaster"`,
   * `notice: "checks"`, after the `checks_reported` event holding `verdict`.
   */
  | { type: "checks_reported"; verdict: ReportedVerdict; text: string }
  /** The checks are over: the verdict after them (checks/verdict.ts), with each failed check's failing tests by class (ticket 04). */
  /**
   * Milestone twelve, ticket 03 (budgets.ts): before a request, a budget was found reached, as this session's record's
   * `budget_reached` holds it. The request waits; `text` says which budget and what it leaves out.
   */
  | ({ type: "budget_reached"; text: string } & BudgetReached)
  /**
   * The tree's chief asks the developer to raise a reached budget or stop (on the chief's stream, for every session of
   * the tree): answered as a permission prompt is, a positive amount raising it (`suggested`, once more), anything else stopping.
   */
  /** `questionId` names this question: an answer that names it (`readAnswer`'s `question`, the app's route) is this question's. */
  | ({ type: "budget_asked"; questionId: string; text: string; suggested: number } & BudgetReached)
  /** The developer's answer, as the chief's record's `budget_decided` holds it: a raise (`by`, the new `limit`) or a stop. */
  | ({ type: "budget_decided" } & BudgetDecided)
  /** This session's turn ended at a request boundary because the developer chose to stop at a budget. */
  | { type: "budget_stopped"; text: string }
  | { type: "checks_ended"; withinTurn?: true; verified: boolean; whyNot: string[]; checks: { name: string; required: boolean; outcome: CheckOutcome; words: string; tests?: FailingTests }[] }
  /** What the session's browser did (milestone fourteen, ADR-0029), as recorded in `browser_action`: a tool call's action, or a navigation refused. */
  | ({ type: "browser_action" } & BrowserActionFields);

/**
 * A call an extension's `tool_call` handler blocked (ticket 03; ADR-0013), as the record's `permission`
 * holds it: `by` names the extension, `reason` is what the model was told.
 */
export type ExtensionBlock = { decision: "denied"; by: string; how: "extension"; reason: string };

/** A call a read-only job's worker may not make (ADR-0023): refused without asking. */
export type AccessBlock = { decision: "denied"; by: "access"; how: "access"; reason: string };



/** A reached budget, as `budget_reached` records it: `session` is the session whose request found it. */
export type BudgetReached = {
  scope: BudgetScope;
  session: string;
  unit: string;
  notional?: true;
  limit: number;
  spent: number;
  unknown: { turns: number; tokens: number };
  apart: number;
  hard?: true;
  blocked?: string;
  next?: number;
  reserved?: number;
};

/** A decision about a reached budget (`budget_decided`): `session` names the session whose session budget it raises. */
export type BudgetDecided = { scope: BudgetScope; session: string; unit: string; decision: "raise" | "stop"; by?: number; limit: number };

export type RunnerEventListener = (event: RunnerEvent) => void;

/**
 * Why a session ended, as its record's `session_end` gives it: the user typed
 * /exit or ended it from the app (`user_exit`), the app closed with it running
 * (`app_closed`), Ctrl+C at the prompt twice (`interrupt`), or Ctrl+C again
 * while a turn would not stop (`interrupted_twice`), or a Handoff was drafted
 * in its last turn (`handoff`, ADR-0002).
 */
/** `reported`: a worker that gave its report to its chief (ADR-0023); `cancelled`: a worker the developer cancelled (ticket 05). */
export type EndReason = "user_exit" | "app_closed" | "interrupt" | "interrupted_twice" | "handoff" | "reported" | "cancelled";