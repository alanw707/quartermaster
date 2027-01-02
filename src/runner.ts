import { type SessionPhase } from "./session-phase.ts";
import { type Connection } from "./gateway.ts";
import { roleList } from "./model-roles.ts";
import { UnusableRecord } from "./session-facts.ts";
import { type PermissionLevel } from "./permissions.ts";
import { type RequestGate } from "./request-gate.ts";
import { WorkflowError } from "./session-workflow.ts";
import type { BriefStart, HandoffStart, SessionOptions, StartedFrom } from "./session-options.ts";
import { type HandoffTrigger } from "./handoff-settings.ts";
import { type Skill } from "./skills.ts";
import { SessionMemory } from "./memory/session.ts";
import { CheckpointStore } from "./checkpoints/store.ts";
import { SeenFiles } from "./checkpoints/seen.ts";
import type { CheckConfig } from "./checks/config.ts";
import { DELEGATE } from "./workers/delegate.ts";
import type { PendingGate, WorkflowState } from "./workflows/state.ts";
import { SessionBrowser } from "./browser/session-browser.ts";
import { DEFAULT_ORIGINS } from "./browser/origins.ts";
import { type RunnerContext, type ModelChoice, type AutoContinue, CUT_OFF_REASON, SwitchRefused, TurnRunningError } from "./runner-contract.ts";
import * as steering from "./runner-steering.ts";
import * as model from "./runner-model.ts";
import * as access from "./runner-access.ts";
import * as extensions from "./runner-extensions.ts";
import * as turn from "./runner-turn.ts";
import * as workflows from "./runner-workflows.ts";
import * as lifecycle from "./runner-lifecycle.ts";
import type { Session as PublicSession } from "./runner-contract.ts";
import { RunnerFields } from "./runner-fields.ts";
import { setup, prepareProject } from "./runner-setup.ts";
import { prepareFamilies } from "./runner-families.ts";
import { installTools } from "./runner-tools.ts";
import { startRecord } from "./runner-record.ts";
import { attachServices } from "./runner-services.ts";

export type { BriefStart, HandoffStart, SessionOptions, StartedFrom } from "./session-options.ts";
export type { RequestGate };
export { UnusableRecord };
export { WorkflowError };
export { CUT_OFF_REASON, SwitchRefused, TurnRunningError, type ModelChoice, type AutoContinue } from "./runner-contract.ts";
export type Session = PublicSession;

/** Keep the concrete fields private to the runner modules. */
class SessionEngine extends RunnerFields implements RunnerContext {
  // Keep the existing permission gate and cancellation owner until writes
  // settle. Only the successor should spend tokens interpreting the results.
  transferLead() {
    // Reserve the idle boundary through the asynchronous connection and
    // successor claim. A failed start releases the original lead unchanged.
    if (this.current?.signal.aborted || !this.awaitingReports || this.queue.items.length || this.inheritedJobs ||
        this.admission.gates.size || !this.holdLeadReports()) return;
    const owner = this.current;
    const jobs = [...this.groups];
    const lock = Promise.withResolvers<void>();
    this.groups.add(lock.promise);
    return {
      active: () => !!this.current && !this.current.signal.aborted && this.groups.has(lock.promise),
      jobs, reserved: this.leadJobs, reservations: this.reservations, gate: this.options.promptGate ?? this.sharedGate, budget: this.admission.budget,
      take: () => this.workerNotes.splice(0),
      // Abort the source turn even while workers are still setting up.
      stop: () => { if (owner && this.current === owner) this.interrupt(true); },
      release: (committed: boolean) => {
        if (!committed) this.holdForHandoff = false;
        this.groups.delete(lock.promise);
        lock.resolve();
      },
    };
  }
  holdLeadReports() {
    if (this.bot?.name !== "quartermaster" || !this.current || !this.groups.size || this.holdForHandoff) return false;
    this.holdForHandoff = true;
    return true;
  }
  heldLeadReports() {
    return this.holdForHandoff && !this.groups.size && !this.userStopped ? this.workerNotes : undefined;
  }
  readonly trackGroup = steering.trackGroup;
  readonly waitOrSteer = steering.waitOrSteer;
  readonly takeSteering = steering.takeSteering;
  readonly nextMessages = steering.nextMessages;
  readonly steerNow = steering.steerNow;
  readonly beginGoalTurn = steering.beginGoalTurn;
  readonly stopGoalJobs = steering.stopGoalJobs;
  readonly restoreUnconfirmedExit = steering.restoreUnconfirmedExit;
  readonly stopAfterStep = steering.stopAfterStep;
  readonly interrupt = steering.interrupt;
  readonly turn = steering.turn;
  readonly openTurn = steering.openTurn;
  readonly closeTurn = steering.closeTurn;
  readonly takeWaiting = steering.takeWaiting;
  readonly workerModelAllowed = model.workerModelAllowed;
  readonly assertWorkerModel = model.assertWorkerModel;
  readonly keepModel = model.keepModel;
  readonly chooseAutomatic = model.chooseAutomatic;
  readonly switchModel = model.switchModel;
  readonly applySwitch = model.applySwitch;
  readonly fallBack = model.fallBack;
  readonly outputs = access.outputs;
  readonly maskOld = access.maskOld;
  readonly recordBrowserAction = access.recordBrowserAction;
  readonly browserHost = access.browserHost;
  readonly checkPermission = access.checkPermission;
  readonly searchWeb = access.searchWeb;
  readonly decideGated = access.decideGated;
  readonly suggest = extensions.suggest;
  readonly askForSuggestion = extensions.askForSuggestion;
  readonly dropSuggestion = extensions.dropSuggestion;
  readonly changeResult = extensions.changeResult;
  readonly sendMessage = extensions.sendMessage;
  readonly extensionWarning = extensions.extensionWarning;
  readonly ending = extensions.ending;
  readonly handoffEnding = extensions.handoffEnding;
  readonly draft = extensions.draft;
  readonly replyTo = extensions.replyTo;
  readonly propose = extensions.propose;
  readonly run = turn.run;
  readonly alwaysOnFolders = workflows.alwaysOnFolders;
  readonly refreshSkills = workflows.refreshSkills;
  readonly runSkill = workflows.runSkill;
  readonly planRun = workflows.planRun;
  readonly startWorkflow = workflows.startWorkflow;
  readonly assignWorkers = workflows.assignWorkers;
  readonly desktopTurn = workflows.desktopTurn;
  readonly runWorkflowStage = workflows.runWorkflowStage;
  readonly stopWorkflow = workflows.stopWorkflow;
  readonly answerGate = workflows.answerGate;
  readonly revalidatePendingGate = workflows.revalidatePendingGate;
  readonly addRequestGate = lifecycle.addRequestGate;
  readonly recordWorkspace = lifecycle.recordWorkspace;
  readonly headMoved = lifecycle.headMoved;
  readonly emit = lifecycle.emit;
  readonly tellPhase = lifecycle.tellPhase;
  readonly lastReply = lifecycle.lastReply;
  readonly answerCutOffCalls = lifecycle.answerCutOffCalls;
  readonly meterCutOffTurn = lifecycle.meterCutOffTurn;
  readonly verdict = lifecycle.verdict;
  readonly verdictView = lifecycle.verdictView;
  readonly runChecks = lifecycle.runChecks;
  readonly end = lifecycle.end;
  readonly recall = lifecycle.recall;

  stopBackgroundJob(id: number, startedAt: number) { return this.jobs.stopOne(id, startedAt); }
  get backgroundJobs() { return this.jobs.snapshot(); }
  get skills(): readonly Skill[] { return this.commandSkillList; }
  /**
   * The text of the reply being streamed that is not in the record yet: empty
   * once its `assistant_message` is recorded. A client that opens mid-reply
   * reads the record and this in one step, and so sees every piece of the reply once.
   */
  get replyInProgress(): string {
    return this.recorder.streaming;
  }
  get lastTurnInterrupted(): boolean {
    return this.interruptedLast;
  }

  /** What the session runs on: for a continued session, what its record holds. */
  get runsOn(): { provider: Connection["provider"]; model: string; cwd: string; permissionLevel: PermissionLevel } {
    return { provider: this.connection.provider, model: this.model.id, cwd: this.cwd, permissionLevel: this.permissionLevel };
  }

  get acceptsChatImages(): boolean {
    return this.model.input.includes("image");
  }

  get modelChoice(): ModelChoice {
    return {
      provider: this.connection.provider,
      model: this.model.id,
      wire: this.model.api,
      thinking: this.thinking,
      contextLimit: this.contextLimit ?? (this.meter.contextLimit ? { tokens: this.meter.contextLimit, source: "price table" } : null),
      thinkingLevels: this.connection.thinkingLevels,
      contextWindows: this.connection.contextWindows,
      // Milestone twelve: the role in effect, and every role the settings map (through the pin), for the model menu.
      ...(this.role !== undefined ? { role: this.role } : {}),
      roles: roleList(this.settings.settings.models).map(({ role, provider, model }) => ({ role, provider, model })),
      pin: this.settings.settings.models.pin,
      ...(this.settings.settings.models.auto?.length && !this.settings.settings.models.pin && !this.access ? { auto: this.objective ?? null } : {}),
    };
  }


  /**
   * The session's own browser (milestone fourteen, ticket 01; ADR-0029): made on first use, and
   * Edge itself starts (or is joined, one per process) only when something browses. Its context is closed in `end`.
   */
  get browser(): SessionBrowser {
    this.sessionBrowser ??= new SessionBrowser({
      sessionId: this.record.sessionId,
      headless: this.settings.settings.browser.headless,
      origins: this.browserOrigins,
      // A link, script or redirect that would leave the approved origins (ticket 02), stopped and recorded.
      onRefused: (url) => this.recordBrowserAction({ action: "navigation", url, refused: "origin" }),
      onCrash: (message) => this.recordBrowserAction({ action: "navigation", error: message }),
    });
    return this.sessionBrowser;
  }

  /** The origins the browser may open: the config's `browser.origins`, or localhost's when it names none. */
  get browserOrigins(): readonly string[] {
    return this.settings.settings.browser.origins ?? DEFAULT_ORIGINS;
  }


  /** Where the session stands (session-phase.ts): what it does, or what it waits for from the developer. */
  get phase(): SessionPhase {
    return this.phases.phase(this.extensions?.dialogs.pending[0], this.pendingGate);
  }
  /** The turns done, as the developer counts them. */
  get turnCount(): number {
    return this.turns;
  }

  get stoppedAt(): string | undefined {
    return this.stopAsked;
  }


  /** The workflow this session runs, as its record says; undefined when none was started or carried. */
  get workflowNow(): WorkflowState | undefined {
    return this.flow.now;
  }

  /** The gate waiting for the developer's answer (ticket 04), if any. */
  get pendingGate(): PendingGate | undefined {
    return this.flow.pendingGate;
  }

  /** A stage has started and its instructions wait to be sent: the client runs `runWorkflowStage` next, as it runs a due Handoff. */
  get workflowStageDue(): boolean {
    return this.flow.stageWaiting;
  }
  get canDelegate(): boolean {
    return this.tools.some((tool) => tool.name === DELEGATE);
  }


  /**
   * Whether the automatic Handoff is on in the settings but can never fire,
   * because the model's context limit is unknown. A client says so once at
   * session start: only an asked-for Handoff will come.
   */
  get handoffTriggerUnavailable(): boolean {
    return this.handoffSettings.contextShare !== null && this.meter.contextLimit === null;
  }

  /**
   * The automatic trigger: set when the last turn ended at or past
   * `handoff.contextShare` of a known context limit. A client checks it after
   * each turn and, when set, requests a Handoff before reading the next message.
   * Cleared by the next turn, including the drafting turn itself.
   */
  get handoffDue(): HandoffTrigger | undefined {
    return this.ended ? undefined : this.due;
  }

  /**
   * What auto-continue does with an automatic Handoff of this session (not one
   * the developer asked for): `start`, with the count to carry in the new
   * session's `started_from`; `wait` when `handoff.autoContinue` is off; or
   * `limit` when `handoff.autoContinueLimit` automatic Handoffs in a row have
   * already auto-continued, so this one waits for the developer.
   */
  get autoContinueDecision(): AutoContinue {
    const { autoContinue, autoContinueLimit: limit } = this.handoffSettings;
    if (!autoContinue) return { do: "wait" };
    if (this.autoContinueCount >= limit) return { do: "limit", limit };
    return { do: "start", count: this.autoContinueCount + 1, limit };
  }

  /** Whether `session_end` has been written. */
  get ended(): boolean {
    return this.endReason !== undefined;
  }

  /** The worktree's setup (`worktrees.setup`) as it ran before the first turn; undefined before then or with none. */
  get worktreeSetup(): import("./worktree-setup.ts").WorktreeSetupRun | undefined {
    return this.sessionChecks.setupResult;
  }

  /** The checks this session runs: the settings' (milestone nine), read at its start. */
  get checks(): readonly CheckConfig[] {
    return this.sessionChecks.list;
  }

  constructor(options: SessionOptions) {
    super();
    const initial = setup.call(this, options);
    const { recorded, chat } = initial;
    const { settings } = this.settings;
    let memoryStart: ReturnType<SessionMemory["selectStartup"]> | undefined;
    let sizes: ReturnType<typeof installTools>;
    if (chat) {
      // No project discovery, even for a chat continued in a different environment.
      this.memory = new SessionMemory({ cwd: this.cwd, ...settings.memory, disabled: true });
      this.checkpoints = CheckpointStore.forFolder(this.cwd);
      this.seen = new SeenFiles();
      this.outputRoot = "";
      this.skillReadRoots = [];
      this.discoveredSkills = this.commandSkillList = [];
      this.skillNotices = [];
      this.extensions = options.extensions;
      this.readOnlyTools = new Set();
      this.hiddenNames = [];
      this.tools = [];
      this.systemPrompt = recorded!.systemPrompt;
      this.handoffPrompts = {
        handoff: { name: "HANDOFF.md", text: "", source: "builtin", layer: "builtin" },
        handoffRules: { name: "HANDOFF-RULES.md", text: "", source: "builtin", layer: "builtin" },
      };
    } else {
      const project = prepareProject.call(this, options, initial);
      const families = prepareFamilies.call(this, options, project, recorded, opts => new SessionEngine(opts));
      memoryStart = families.memoryStart;
      sizes = installTools.call(this, options, recorded, project, families);
    }
    startRecord.call(this, options, recorded, memoryStart, sizes);
    attachServices.call(this, options);
  }
}

export const Session: new (options: SessionOptions) => Session = SessionEngine;
