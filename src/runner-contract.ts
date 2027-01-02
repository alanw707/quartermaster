import { type SessionPhase } from "./session-phase.ts";
import { type AgentMessage, type AgentTool } from "@mariozechner/pi-agent-core";
import { type OutputStore } from "./context/output-store.ts";
import { type Connection, type ContextLimit } from "./gateway.ts";
import { type Objective, type SwitchReason } from "./model-roles.ts";
import { SessionRecord, type SessionEvent } from "./record.ts";
import { decide, type PermissionLevel } from "./permissions.ts";
import { type ShellChoice } from "./tools/index.ts";
import { TurnRecorder } from "./turn-recorder.ts";
import { type RequestGate } from "./request-gate.ts";
import { type ThinkingSetting } from "./settings.ts";
import { type ProviderLimitError } from "./retry.ts";
import type { InterruptOutcome } from "./interrupt.ts";
import type { EndReason, RunnerEvent } from "./events.ts";
import type { EndingTurn, ExtensionEventName, SendOptions } from "./extension-events.ts";
import { type Proposal, type ProposalDraft } from "./proposals.ts";
import type { ChatImage } from "./chat-image.ts";
import type { WrittenByQuartermaster } from "./session-options.ts";
import { type HandoffTrigger } from "./handoff-settings.ts";
import { type LoadedSettings } from "./settings.ts";
import { type PromptText, type SessionPrompts } from "./prompts.ts";
import { MessageQueue, type QueuedMessage } from "./queue.ts";
import { type Skill, type SkillNote } from "./skills.ts";
import { type PlanNote, type PlanPick } from "./plan-draft.ts";
import type { Plan } from "./studio.ts";
import { SessionMemory } from "./memory/session.ts";
import type { SessionExtensions } from "./extensions.ts";
import { CheckpointStore } from "./checkpoints/store.ts";
import { type HeadMoved } from "./checkpoints/head.ts";
import type { CheckConfig } from "./checks/config.ts";
import { CheckLedger } from "./checks/ledger.ts";
import type { Verdict } from "./checks/verdict.ts";
import type { VerdictView } from "./checks/view.ts";
import { RunningWorkers } from "./workers/running.ts";
import { type Access } from "./workers/jobs.ts";
import type { GateFields, PendingGate, WorkflowState } from "./workflows/state.ts";
import { SessionBrowser } from "./browser/session-browser.ts";
import { type BrowserActionFields, type BrowserHost } from "./browser/tool.ts";
import { type SearchReply } from "./web/search.ts";
import type { RunnerFields } from "./runner-fields.ts";

/** The result given, when a session is recovered, to a tool call qm never recorded a result for. */
export const CUT_OFF_REASON =
  "qm stopped before this call returned (a crash or a kill), so its result is unknown. It may not have run, may have run in part, or may have finished. Check the state it would have changed before relying on it or running it again.";
export const INTERRUPTED_REASON = "The user interrupted the turn (Ctrl+C) before this call ran. It did not run and nothing was changed.";



/**
 * What auto-continue does with an automatic Handoff: `start` the new session
 * at once, as the `count`th of `limit` in a row; `wait` for the developer,
 * because `handoff.autoContinue` is off; or wait because the `limit` is reached.
 */
export type AutoContinue = { do: "start"; count: number; limit: number } | { do: "wait" } | { do: "limit"; limit: number };
/** A model switch asked for while a turn runs (ADR-0018): it waits for the turn to end. */
export class TurnRunningError extends Error {}

/** A model switch the model does not allow: a thinking level or context window it does not offer. Nothing is recorded. */
export class SwitchRefused extends Error {}

/** What a session's next request is sent with, and what its model offers (`Session.modelChoice`; ADR-0018). */
export type ModelChoice = {
  provider: Connection["provider"];
  model: string;
  wire: string;
  thinking: ThinkingSetting;
  contextLimit: ContextLimit | null;
  thinkingLevels: string[];
  contextWindows: ContextLimit[];
  /** The role the model is in effect for (milestone twelve); absent after the developer's own pick. */
  role?: string;
  /** Every role the settings map, resolved through the pin when there is one (ADR-0026). */
  roles: { role: string; provider: string; model: string }[];
  /** The pinned model, "provider/model", or null. */
  pin: string | null;
  auto?: Objective | null;
};

/** Public session surface shared by CLI, desktop, workers and evaluations. */
export interface Session {
  readonly chatOnly: boolean;
  readonly record: SessionRecord;
  readonly ledger: CheckLedger;
  readonly checkpoints: CheckpointStore;
  readonly prompts: SessionPrompts | undefined;
  readonly handoffPrompts: {
      handoff: PromptText;
      handoffRules: PromptText;
  };
  readonly permissionLevel: PermissionLevel;
  readonly access: Access | undefined;
  transferLead(): import("./session-options.ts").LeadTransfer | undefined;
  holdLeadReports(): boolean;
  heldLeadReports(): readonly string[] | undefined;
  steerNow(): void;
  beginGoalTurn(id: string): () => void;
  stopGoalJobs(id: string): Promise<boolean>;
  restoreUnconfirmedExit(id: string): void;
  stopBackgroundJob(id: number, startedAt: number): Promise<"inactive" | "already" | "requested" | "failed">;
  get backgroundJobs(): import("./tools/job.ts").JobStatus[];
  readonly settings: LoadedSettings;
  readonly projectFiles: string[];
  readonly shell: ShellChoice;
  get skills(): readonly Skill[];
  readonly alwaysOn: readonly {
      name: string;
      path: string;
      folder: string;
  }[];
  readonly skillNotices: string[];
  readonly extensions: SessionExtensions;
  readonly memory: SessionMemory;
  readonly workers: RunningWorkers;
  readonly previousRun?: import("./studio.ts").Progress;
  readonly queue: MessageQueue;
  get replyInProgress(): string;
  get lastTurnInterrupted(): boolean;
  get runsOn(): {
      provider: Connection["provider"];
      model: string;
      cwd: string;
      permissionLevel: PermissionLevel;
  };
  get acceptsChatImages(): boolean;
  keepModel(): void;
  chooseAutomatic(draft: string, requested?: Objective): Promise<void>;
  get modelChoice(): ModelChoice;
  switchModel(connection: Connection, choice?: {
      thinking?: ThinkingSetting;
      contextTokens?: number;
  }, reason?: SwitchReason): ModelChoice;
  get browser(): SessionBrowser;
  get browserOrigins(): readonly string[];
  addRequestGate(gate: RequestGate): () => void;
  get phase(): SessionPhase;
  get turnCount(): number;
  suggest(): Promise<string | undefined>;
  stopAfterStep(reason: string): void;
  get stoppedAt(): string | undefined;
  interrupt(byUser?: boolean): InterruptOutcome;
  turn(text: string, marker?: WrittenByQuartermaster, note?: SkillNote | PlanNote, images?: ChatImage | ChatImage[]): Promise<boolean>;
  ending(reason: EndReason): Promise<void>;
  handoffEnding(): Promise<{
      before: {
          text: string;
          fields: Record<string, unknown>;
      }[];
      added: (EndingTurn & {
          by: string;
      })[];
  }>;
  draft(prompts: {
      text: string;
      fields: Record<string, unknown>;
  }[], marker: WrittenByQuartermaster): Promise<boolean>;
  replyTo(by: string, reply: (text: string) => string | void, text: string): string;
  refreshSkills(): {
      count: number;
      notices: string[];
  };
  runSkill(name: string, args: string, typed?: string): Promise<boolean>;
  planRun(pick: PlanPick, request: string, template?: Plan): Promise<boolean>;
  get workflowNow(): WorkflowState | undefined;
  get pendingGate(): PendingGate | undefined;
  get workflowStageDue(): boolean;
  startWorkflow(name: string, request?: string, typed?: string, prepared?: import("./workflows/file.ts").Workflow): Promise<boolean>;
  get canDelegate(): boolean;
  workerPromptChars(): number;
  readonly bot?: ReturnType<typeof import("./bots.ts").botProfile>;
  readonly workerProfiles: readonly import("./agents/profiles.ts").AgentProfile[];
  assignWorkers(jobs: import("./studio.ts").Assignment[], signal: AbortSignal, standalone?: boolean, target?: import("./studio.ts").DelegationTarget): Promise<{
      toolCallId: string;
      ok: boolean;
      report: string;
  }>;
  desktopTurn(input: {
      kind: "continuation";
      text: string;
      goalId?: string;
  } | {
      kind: "answer";
      text: string;
      goalId: string;
  }): Promise<boolean>;
  runWorkflowStage(): Promise<boolean>;
  stopWorkflow(): void;
  answerGate(stage: string, decision: GateFields["decision"], via: GateFields["via"], revision?: number): void;
  revalidatePendingGate(): void;
  get handoffTriggerUnavailable(): boolean;
  get handoffDue(): HandoffTrigger | undefined;
  get autoContinueDecision(): AutoContinue;
  lastReply(): string | undefined;
  get ended(): boolean;
  get worktreeSetup(): import("./worktree-setup.ts").WorktreeSetupRun | undefined;
  get checks(): readonly CheckConfig[];
  verdict(): Verdict;
  verdictView(): VerdictView;
  runChecks(options?: {
      baselineOnly?: boolean;
      afterTurn?: boolean;
      names?: readonly string[];
  }): Promise<Verdict>;
  end(reason: EndReason): void;

}

/** Internal operations shared across the session's phases. */
export interface RunnerContext extends RunnerFields, Omit<Session, keyof RunnerFields> {
  trackGroup(call: string, work: Promise<Awaited<ReturnType<AgentTool["execute"]>>>): void;
  waitOrSteer<T>(work: Promise<T>): Promise<T | "yield">;
  takeSteering(): ReturnType<TurnRecorder["deliver"]>;
  nextMessages(signal: AbortSignal): Promise<ReturnType<TurnRecorder["deliver"]>>;
  openTurn(): AbortController;
  closeTurn(): QueuedMessage[];
  takeWaiting(): { text: string; fields: Record<string, unknown> }[];
  workerModelAllowed(target: string): boolean;
  assertWorkerModel(connection: Connection): void;
  applySwitch(connection: Connection, contextLimit: ContextLimit | undefined, chosenThinking: ThinkingSetting | undefined, reason: SwitchReason): void;
  fallBack(limit: ProviderLimitError, tried: string[], history: readonly AgentMessage[], autoTurn: boolean, needsImages: boolean): Promise<boolean>;
  outputs(): OutputStore;
  maskOld(messages: AgentMessage[]): AgentMessage[];
  recordBrowserAction(fields: BrowserActionFields): void;
  browserHost(): BrowserHost;
  checkPermission(toolCallId: string, name: string, args: unknown, signal?: AbortSignal): Promise<{ block: boolean; reason: string } | undefined>;
  searchWeb(toolCallId: string, query: string, signal: AbortSignal | undefined): Promise<SearchReply>;
  decideGated(check: Parameters<typeof decide>[0], toolName: string, args: unknown): ReturnType<typeof decide>;
  askForSuggestion(prompt: string, signal: AbortSignal): Promise<string | undefined>;
  dropSuggestion(): Promise<void>;
  changeResult(toolCallId: string, name: string, args: unknown, result: { content: any[] }, isError: boolean): Promise<Awaited<ReturnType<SessionExtensions["events"]["toolResult"]>> | undefined>;
  sendMessage(by: string, text: string, options: SendOptions): void;
  extensionWarning(by: string, event: ExtensionEventName, problem: string): void;
  propose(by: string, drafts: readonly ProposalDraft[]): Proposal[];
  run(prompts: { text: string; fields: Record<string, unknown>; images?: ChatImage[] }[], marker?: WrittenByQuartermaster): Promise<boolean>;
  alwaysOnFolders(): string[];
  recordWorkspace(earlier?: readonly SessionEvent[]): void;
  headMoved(): { moved: HeadMoved; text: string; prompt: { text: string; fields: Record<string, unknown> } } | undefined;
  emit(event: RunnerEvent): void;
  tellPhase(): void;
  answerCutOffCalls(earlier: readonly SessionEvent[]): number;
  meterCutOffTurn(earlier: readonly SessionEvent[], unanswered: number): void;
  recall(text: string): ReturnType<SessionMemory["recall"]> | undefined;
}
