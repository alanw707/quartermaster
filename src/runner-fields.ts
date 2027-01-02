import { CompactCalls } from "./tools/compact.ts";
import { ContextPlanner } from "./context/planner.ts";
import { PhaseTracker } from "./session-phase.ts";
import { type AgentMessage, type AgentTool } from "@mariozechner/pi-agent-core";
import { type Api, type Model } from "@mariozechner/pi-ai";
import { UsageMeter } from "./cost.ts";
import { Jobs, readOnlyCall, type ReadOnly } from "./tools/index.ts";
import { type OutputStore } from "./context/output-store.ts";
import { preview } from "./context/preview.ts";
import { type Masking } from "./context/masking.ts";
import { type Summarising } from "./context/summary.ts";
import { type Connection, type ContextLimit, type ProviderName } from "./gateway.ts";
import { type Objective } from "./model-roles.ts";
import { SessionRecord } from "./record.ts";
import { type PermissionLevel, type RuleBook } from "./permissions.ts";
import { type ShellChoice } from "./tools/index.ts";
import { asOp, FILE, isFileOp } from "./tools/file-op.ts";
import { ReadAhead } from "./tools/read-ahead.ts";
import { TurnRecorder, type TurnPhase } from "./turn-recorder.ts";
import { RequestAdmission } from "./request-gate.ts";
import { SessionChecks } from "./session-checks.ts";
import { SessionWorkflow } from "./session-workflow.ts";
import { type ThinkingSetting } from "./settings.ts";
import { TurnWarnings } from "./warnings.ts";
import { AttemptLog } from "./retry.ts";
import type { EndReason, RunnerEvent } from "./events.ts";
import type { PromptRef } from "./extension-events.ts";
import type { SessionOptions } from "./session-options.ts";
import { type HandoffSettings, type HandoffTrigger } from "./handoff-settings.ts";
import { type LoadedSettings } from "./settings.ts";
import { type PromptText, type SessionPrompts } from "./prompts.ts";
import { MessageQueue } from "./queue.ts";
import { type Skill } from "./skills.ts";
import { SessionMemory } from "./memory/session.ts";
import { type Lookup } from "./lookup.ts";
import type { SessionExtensions } from "./extensions.ts";
import { CheckpointStore } from "./checkpoints/store.ts";
import { type GitRepo } from "./checkpoints/git.ts";
import { SeenFiles } from "./checkpoints/seen.ts";
import { ShellScan } from "./checkpoints/shell-scan.ts";
import { CheckLedger } from "./checks/ledger.ts";
import { promptGate } from "./workers/delegate.ts";
import { RunningWorkers } from "./workers/running.ts";
import { CodeTools } from "./code/tools.ts";
import { type Access } from "./workers/jobs.ts";
import { SessionBrowser } from "./browser/session-browser.ts";

/** Initialized in order by the session constructor before accepting a turn. */
export abstract class RunnerFields {
  workerPromptChars!: () => number;
  workerProfiles: readonly import("./agents/profiles.ts").AgentProfile[] = [];
  bot?: ReturnType<typeof import("./bots.ts").botProfile>;
  abstract emit(event: RunnerEvent): void;
  chatOnly!: boolean;
  record!: SessionRecord;
  /** What the verdict reads of the record, kept as it is appended (`CheckLedger`), so judging never reads the record again. */
  ledger!: CheckLedger;
  readonly messages: AgentMessage[] = [];
  /** The provider and model the next request goes to: the connection's at start, another after `switchModel` (ADR-0018). */
  connection!: Connection;
  model!: Model<Api>;
  /** The context limit the meter measures against: the connection's, or the one chosen at a switch. */
  contextLimit!: ContextLimit | undefined;
  /** How hard the model thinks (ADR-0017): the settings' level for a new session, the recorded one for a continued session. */
  thinking!: ThinkingSetting;
  /** The role the model is in effect for (milestone twelve): undefined after the developer's own pick. */
  role!: string | undefined;
  /** Why a listed fallback was not taken in the running turn, said after its failure (ADR-0026). */
  fallbackNotes: string[] = [];
  tools!: AgentTool<any>[];
  /** The project folder the tools work in. */
  cwd!: string;
  /** The git repository the folder is in, read once at start; undefined outside git (milestone eight). */
  repo!: GitRepo | undefined;
  /** Where the session checkpoints the contents of the files it changes (ADR-0021). */
  checkpoints!: CheckpointStore;
  /** The stale-file guard's memory: what the session last saw of each file, rebuilt from the record for a continued session. */
  seen!: SeenFiles;
  compact?: CompactCalls;
  /** The scan around each shell command (ticket 02): in git only, undefined outside it. */
  shellScan!: ShellScan | undefined;
  /** The last HEAD the model was told of (ticket 04): the `workspace` event's at start, then each `head_moved`'s; null outside git. */
  lastHead: string | null = null;
  systemPrompt!: string;
  renderSystem?: SessionPrompts["renderSystem"];
  /**
   * Every text a new session's model reads (system prompt, tool descriptions,
   * Handoff instruction and template), resolved from the prompt files once,
   * here, and never read again: editing a file changes only later sessions
   * (ADR-0012). Undefined for a continued session, which sends its recorded
   * system prompt and tool definitions.
   */
  prompts!: SessionPrompts | undefined;
  /**
   * The Handoff drafting instruction and rule-built template this session
   * uses: a new session's from `prompts`; a continued one's resolved when it
   * was continued (they are not in the record); the drafting turn records which it used.
   */
  handoffPrompts!: { handoff: PromptText; handoffRules: PromptText };
  /** The permission level, fixed for the session and in its `session_start`; a continued session keeps its recorded one. */
  permissionLevel!: PermissionLevel;
  /** A worker's access, from its `started_from` (ADR-0023): `read` decides its calls at the read-only level. Undefined for any other session. */
  access!: Access | undefined;
  workerProviders?: import("./providers.ts").ProviderName[];
  agentSearch = false;
  toolOutputCap!: number;
  /** The preview rules asked, in order, what the model sees of a new result (milestone seven); a continued session keeps its recorded ones. */
  previewRules!: readonly string[];
  /** Masking old tool outputs (ADR-0020), fixed for the session; null when off. */
  masking!: Masking | null;
  /** History summaries (milestone 7B, ADR-0028), fixed for the session; null when off. */
  summarising!: Summarising | null;
  /**
   * The context planner (ADR-0020, ADR-0028): the masks in force (tool call id to the line sent in its result's
   * place, each in a recorded `context_masked`) and the summary in force (by a recorded `history_summarised`).
   * `qm replay` plans with the same planner, so it reproduces these decisions from the record.
   */
  context!: ContextPlanner;
  /** Background commands. */
  readonly jobs = new Jobs();
  readonly sharedGate = promptGate();
  readonly groups = new Set<Promise<void>>();
  readonly workerNotes: string[] = [];
  reservations = { count: 0 };
  leadJobs = 0;
  holdForHandoff = false;
  awaitingReports = false;
  inheritedJobs = 0;

  replyController?: AbortController | undefined;
  userStopped = false;

  /** Session-owned language server (ADR-0025). */
  code!: CodeTools | undefined;
  /** Every result's full text, outside the record (milestone seven); opened on the first result. */
  outputStore?: OutputStore;
  meter!: UsageMeter;
  warnings!: TurnWarnings;
  /** The `handoff` settings, read once at session start. */
  handoffSettings!: HandoffSettings;
  /** The settings this session started with: values, their sources, and notices about the files. */
  settings!: LoadedSettings;
  /**
   * Every project file (`.quartermaster/...`) this session used, relative to
   * its folder, as its `session_start` lists them. Every folder is trusted:
   * they always apply, and are listed instead of asked about.
   */
  projectFiles!: string[];
  /** The shell the shell tool runs commands in, from the `shell` setting; `shell.label` is what the system prompt's `{{shell}}` names. */
  shell!: ShellChoice;
  /** Built-in and extension commands shadow skills only in the slash menu. */
  agentSkills?: Set<string>;
  discoveredSkills!: readonly Skill[];
  disabledSkills: string[] = [];
  commandSkillList!: Skill[];
  /**
   * The skills whose bodies this session's system prompt holds (`skills.alwaysOn`, issue #101), by name and path:
   * a new session's as chosen at start, a continued one's as its `session_start` recorded them.
   */
  alwaysOn: readonly { name: string; path: string; folder: string }[] = [];
  skillReadRoots!: string[];
  outsideOnce?: { id: string; tool: string; path: string };
  outputRoot!: string;
  /** Warning lines about skills that are not commands because a built-in command has their name (and, continued, skills skipped). */
  skillNotices!: string[];
  /** The extensions loaded at start, in `session_start` order, with what they registered. */
  extensions!: SessionExtensions;
  /** The extension tools that run without asking; a late source's join when a search lists them (ticket 08). */
  readOnlyTools!: Set<string>;
  /** What each built-in, code, browser, lookup, `delegate` and `stage_done` tool declares as `readOnly`, by name. */
  readonly declaredReadOnly = new Map<string, ReadOnly | undefined>();
  /** Pure lookups asked for together run ahead of their turn, each call's record events still in order (tools/read-ahead.ts). */
  readAhead?: ReadAhead;
  /**
   * Whether a call changes nothing: its tool declares so, or it is an extension tool registered `readOnly`. A `file`
   * call is decided as its op (`asOp`), which the `file` tool answers when the session has it in place of `read`.
   */
  readonly readOnlyCall = (name: string, args: unknown): boolean =>
    this.readOnlyTools.has(name) ||
    (this.declaredReadOnly.has(name) || !isFileOp(name)
      ? readOnlyCall({ readOnly: this.declaredReadOnly.get(name) }, args)
      : readOnlyCall({ readOnly: this.declaredReadOnly.get(FILE) }, { ...(args as object), op: name }));
  /** `tool_search` and `use_tool`, over the tools behind them (ADR-0014); undefined when nothing is behind the lookup. */
  lookup!: Lookup | undefined;
  /** The tools behind the lookup, by name, in catalogue order, as `session_start.lookup` records them. */
  hiddenNames!: readonly string[];
  /** The "always allow" rules: the user's and the project's, read afresh at each call. */
  rules!: RuleBook;
  /** The session's memory (ADR-0015): `{{memory}}` at start, recall before developer messages, and the memory tools. */
  memory!: SessionMemory;
  /** Set when the last turn ended at or past `handoff.contextShare`; see `handoffDue`. */
  due!: HandoffTrigger | undefined;
  /** Automatic Handoffs in a row that ended in auto-continue, up to this session; 0 once the developer types a message. */
  autoContinueCount!: number;
  attempts!: AttemptLog;
  /** The connection's request capture, retries and response scan; made afresh for each connection (`watchConnection`). */
  responses!: { settled(): Promise<void>; within<T>(work: () => T): T };
  watchConnection!: (connection: Connection) => { settled(): Promise<void>; within<T>(work: () => T): T };
  turns = 0;
  /** The running turn's abort controller; undefined between turns. */
  current!: AbortController | undefined;
  interruptPhase: TurnPhase = { during: "reply" };
  /** Where the session stands, kept from what it emits (`phase`). */
  readonly phases = new PhaseTracker();
  endReason!: EndReason | undefined;

  /** The session's checks (session-checks.ts): the baseline, auto-verify, `/verify`, the verdict and the report to the model. */
  sessionChecks!: SessionChecks;
  /** Why the running (or last) turn was asked to stop at its next boundary (`stopAfterStep`). */
  stopAsked!: string | undefined;
  /** A chief's workers running now (milestone ten, ticket 05), to list and cancel. */
  readonly workers = new RunningWorkers();
  /** Which model requests may go (request-gate.ts): the tree's budgets and the request gates in force, shared with workers. */
  admission!: RequestAdmission;
  previousRun?: import("./studio.ts").Progress;
  /** The workflow this session runs (milestone thirteen; session-workflow.ts), as its record says. */
  flow!: SessionWorkflow;
  /** Whether Ctrl+C stopped the last turn that ran. */
  interruptedLast = false;
  /** The running turn's events as record events and runner events (turn-recorder.ts), and what lives between them. */
  recorder!: TurnRecorder;
  /**
   * Messages queued for the running turn (ticket 05): steers and follow-ups,
   * taken by the loop and recorded only then. Open only while a turn runs.
   */
  readonly queue = new MessageQueue((items) => {
    this.emit({ type: "queue_changed", items });
    if (this.options.onWorker) this.jobs.steer(items.some(item => item.kind === "steer"));
  });
  /**
   * Messages extensions sent for the next turn (`nextTurn`, or a steer or follow-up with no turn
   * to take it; ticket 03), oldest first: sent before the developer's next message, and recorded then.
   */
  readonly waiting: { by: string; text: string; prompt?: PromptRef }[] = [];
  /** Improvement Proposals recorded in this session so far (ticket 10), for the next one's id. */
  proposalCount = 0;
  /** Whether an extension's `triggerTurn` has asked the client to start a turn that has not started yet. */
  turnAsked = false;
  /** The characters of the system prompt and the tool definitions, which every request carries; counted once. */
  fixedChars!: number | undefined;

  /** Auto is enabled by the developer for this live session only. A manual
   * pick, role, fallback or restart returns to manual selection. */
  objective!: Objective | undefined;
  modelRevision = 0;
  promptChangedAfterTurn = false;

  sessionBrowser!: SessionBrowser | undefined;
  /** The `purpose` of a request a tool is making of its own, while it makes it. */
  aside!: string | undefined;
  options!: Omit<SessionOptions, "continuing">;
  /** The suggestion being asked for, and what stops it: the next turn never waits for a guess. */
  suggesting!: { stop: AbortController; done: Promise<unknown> } | undefined;
}
