/**
 * What a session is made with (`SessionOptions`) and what it starts from (`StartedFrom`), apart from
 * the runner, so the modules that start sessions (handoff, delegate, the workflow) and the runner itself
 * share them without a type-only import closing a cycle (scripts/check-imports.ts fails on any).
 * Each is re-exported where it used to live.
 */
import type { TreeBudget } from "./budget-ledger.ts";
import type { RunnerEventListener } from "./events.ts";
import type { SessionExtensions } from "./extensions.ts";
import type { Connection, ProviderName } from "./gateway.ts";
import type { PermissionLevel } from "./permissions.ts";
import type { ReadAnswer } from "./phase-types.ts";
import type { SessionEvent } from "./record.ts";
import type { LoadedSettings, ThinkingSetting } from "./settings.ts";
import type { Progress } from "./studio.ts";
import type { Access } from "./workers/jobs.ts";
import type { CarriedWorkflow } from "./workflows/state.ts";
import type { SessionWorktree } from "./workspace.ts";

export type SessionOptions = {
  /** Latched by the parent across worker setup, baseline and generation. */
  workerCancelled?: () => boolean;
  /** The provider and model, from the gateway's `connect`. The runner never asks which provider it is. */
  connection: Connection;
  cwd: string;
  /** Hears everything the runner has to say; the runner prints nothing itself. See events.ts. */
  onEvent: RunnerEventListener;
  /** Characters of one tool result let through to the model. */
  toolOutputCap?: number;
  /** Fixed for the session. Defaults to asking before every write, edit and command. */
  permissionLevel?: PermissionLevel;
  /** Reads the developer's answer to a permission prompt; undefined when input has ended. Without it, asked calls are denied. */
  readAnswer?: ReadAnswer;
  /** Local terminal or desktop app only. No worker, bot or standalone server. */
  readDesktopAnswer?: ReadAnswer;
  /**
   * The Handoff this session starts from, recorded as `started_from` right
   * after `session_start` (ADR-0002). `autoContinueCount`, when the session
   * was started by auto-continue: the automatic Handoffs in a row so far,
   * this one included.
   */
  startedFrom?: StartedFrom;
  /** A chief's: each worker its `delegate` starts, once its record holds its start (milestone ten, ticket 07). */
  coordinate?: import("./coordinate.ts").Coordinate;
  onWorker?: (worker: { sessionId: string; record: string }) => void;
  /**
   * The settings for this session's folder, when the client has loaded them
   * already (`qm run` does, for the default provider and model). Otherwise
   * they are loaded here, from `cwd`. Either way they are read once, at start.
   */
  settings?: LoadedSettings;
  /**
   * The record of an ended session to continue (ticket 06): its events, read
   * strictly. The session reopens that record and runs on with what it
   * recorded (system prompt, tool definitions, tool output cap, folder,
   * permission level and the conversation so far); `cwd`, `toolOutputCap`
   * and `permissionLevel` are not used. Its first act is `session_resumed`.
   * Made only by `continueSession` (continue.ts), which checks the record may
   * be continued first.
   */
  continuing?: readonly SessionEvent[];
  /**
   * With `continuing`: the record has no `session_end` because qm stopped without ending the session
   * (continue.ts). Tool calls it left without a result get one saying so, recorded before `session_resumed`.
   */
  recovering?: boolean;
  /**
   * The session's extensions, loaded (`loadExtensions`, which is asynchronous)
   * before the session is made, with the session's id. Their tools join the
   * fixed tool set after the built-ins; the constructor closes registration
   * once `session_start` is written. `noExtensions(id)` for none.
   */
  extensions: SessionExtensions;
  /**
   * Runs a turn an extension's `sendMessage(..., { triggerTurn: true })` starts while the session is
   * idle (ticket 03), so the client can treat it as a turn of its own: `qm serve` marks the session
   * busy, `qm run` holds the next line until it is over. Without it the turn simply runs.
   */
  startTurn?: (run: () => Promise<boolean>) => void;
  /** A worker's agent profile: its instructions take the persona's place, and its skills are loaded. */
  agent?: import("./agents/profiles.ts").AgentProfile;
  sharedSkills?: string[];
  workerRoute?: import("./agents/routing.ts").WorkerRoute;
  /** A new session's thinking level, chosen at start in place of the settings' (ADR-0018); recorded as its `settings.thinking`. */
  thinking?: ThinkingSetting;
  /** The worktree made for a new session to work in (milestone eight, ticket 07): `cwd` is in it. Recorded in `session_start`. */
  worktree?: SessionWorktree;
  /**
   * A Worker's (milestone ten, ticket 03): the folder whose "always allow" rules it uses, its chief's, so a
   * writing worker in its own worktree keeps the chief's rules, and an "always" answer saves to the chief's file.
   */
  rulesFolder?: string;
  /** A review reads tools' inputs from cwd but never loads configuration from the change. */
  reviewFolder?: string;
  /**
   * A Worker's (ticket 03): every decision that asks the developer runs inside it, so a chief's workers put
   * one prompt at a time to the chief's client, which has one place to answer.
   */
  promptGate?: <T>(ask: () => Promise<T>) => Promise<T>;
  /**
   * The role a new session's model was chosen for (milestone twelve), recorded as `session_start.role`:
   * a fallback listed for the role applies to it.
   */
  role?: string;
  /** How a fallback reaches its model (ADR-0026); the gateway's `connect` unless a test gives another. */
  connect?: (provider: ProviderName, model: string) => Promise<Connection>;
  /**
   * A Worker's (milestone twelve, ticket 03): its chief's budgets, shared, so the tree is judged and paused as one.
   * Without it a session with any budget set starts its own, and asks the developer itself.
   */
  budget?: TreeBudget;
  /** In-process lead transfer only. Never populated from request JSON. */
  liveLead?: LeadTransfer;
};

/** A session's `started_from`: a Handoff it starts from (ADR-0002), or a brief a chief gave it (a Worker; ADR-0023). */
export type StartedFrom = HandoffStart | BriefStart;

/** Temporary link between two leads while the original workers finish. */
export type LeadTransfer = {
  active: () => boolean;
  jobs: Promise<void>[];
  take: () => string[];
  stop: () => void;
  release: (committed: boolean) => void;
  gate: NonNullable<SessionOptions["promptGate"]>;
  budget?: TreeBudget;
  reserved: number;
  reservations: { count: number };
};

/** The Handoff a session starts from, and the auto-continue count it carries (ticket 06). */
export type HandoffStart = { kind?: undefined; sessionId: string; text: string; autoContinueCount?: number; workflow?: CarriedWorkflow; desktopRun?: Progress };

/**
 * A Worker's start (milestone ten; ADR-0023): the chief's session, its `delegate` call and the job's
 * place in it (1-based), the job's access, the first message (the brief framed by `WORKER.md`) and that
 * prompt file's source and hash (ADR-0012). No `sessionId`: a worker is not in its chief's Handoff chain.
 */
export type BriefStart = {
  kind: "brief";
  title?: string;
  steps?: string[];
  chief: string;
  toolCallId: string;
  job: number;
  access: Access;
  text: string;
  prompt: { name: string; source: string; hash: string };
  /** The files the job names in scope, listed after the brief (ticket 04). */
  files?: string[];
  /** The job's limits (ticket 04): it stops at the next turn boundary past either. */
  timeLimitMinutes?: number;
  tokenLimit?: number;
};

/**
 * Added to the `user_message` event of a message Quartermaster wrote in the
 * developer's place: the Handoff drafting instruction, with its source and
 * hash. Recorded only; never sent to the provider.
 */
export type WrittenByQuartermaster = {
  writtenBy: "quartermaster";
  purpose: "handoff";
  instruction: { source: string; hash: string };
  /**
   * What extensions added to the instruction (ticket 10: the retrospective's `RETRO.md`), in order,
   * each after a blank line: the extension, and the prompt file its text came from.
   */
  added?: { by: string; prompt?: { name: string; source: string; hash: string } }[];
};
