/**
 * A session's checks (milestone nine, ADR-0022): run between turns (`/verify`, the Verify button, the baseline)
 * or at a turn's end (auto-verify, a workflow stage's claim), each decided as a shell call of its command would
 * be and recorded as `check_run` with the file state it ran on; the verdict on the record as it stands; and the
 * results the model has not been told, told at its next turn (ticket 03).
 */
import { slowBaseline, rememberBaseline } from "./checks/timing.ts";
import { checkAction, executeCheck } from "./checks/execute.ts";
import type { CheckConfig } from "./checks/config.ts";
import type { CheckRun } from "./checks/events.ts";
import type { Verdict } from "./checks/verdict.ts";
import type { CheckLedger } from "./checks/ledger.ts";
import type { VerdictView } from "./checks/view.ts";
import { checksNoticeText, reportDueIn, reportedVerdict, type ReportedVerdict } from "./checks/notice.ts";
import { headOf, type GitRepo } from "./checkpoints/git.ts";
import { outputsDir, type OutputStore } from "./context/output-store.ts";
import { decide, type PermissionLevel, type RuleBook } from "./permissions.ts";
import { proposePrefix } from "./permission-rules.ts";
import { THINKING_LEVELS, type LoadedSettings, type ThinkingSetting } from "./settings.ts";
import type { RunnerEvent } from "./events.ts";
import type { SessionEvent, SessionRecord } from "./record.ts";
import type { ShellChoice } from "./tools/index.ts";
import type { Access } from "./workers/jobs.ts";
import { runCheck } from "./checks/run.ts";
import { setupFailureText, type WorktreeSetupRun } from "./worktree-setup.ts";

/** What the checks use of their session. */
export type ChecksContext = {
  record: SessionRecord;
  /** What the verdict reads of the record, kept as it is appended. */
  ledger: CheckLedger;
  emit(event: RunnerEvent): void;
  settings: LoadedSettings;
  cwd: string;
  repo: GitRepo | undefined;
  shell: ShellChoice;
  permissionLevel: PermissionLevel;
  /** The "always allow" rules, read afresh at each call. */
  rules: RuleBook;
  /** The origins a visual check's browser may open. */
  browserOrigins: readonly string[];
  /** The extension tools that run without asking. */
  readOnlyTools: ReadonlySet<string>;
  readAnswer?: import("./session-phase.ts").ReadAnswer;
  /** `decide`, with a worker's prompt gate around a decision that asks (`Session.decideGated`). */
  decide(check: Parameters<typeof decide>[0], toolName: string, args: unknown): ReturnType<typeof decide>;
  /** The session's Output Store, opened in `dir` when it is not open yet. */
  outputStore(dir: string): OutputStore;
  /** Whether a background job is running, so a check runs beside it. */
  concurrentJob(): boolean;
  ended(): boolean;
  /** Whether a turn is running: checks are refused then, as they run between turns. */
  turnRunning(): boolean;
  /** The model's thinking now, for the boost a newly failing required check asks for (`adaptiveThinking`). */
  thinking(): { reasoning: boolean; level: ThinkingSetting; levels: readonly string[] };
  /** The verdict after a run, before `checks_ended` is told: a pending workflow gate is judged on it. */
  ran(found: Verdict): void;
  /** Whether the session works in a worktree Quartermaster made for it (a writing worker's, `workIn`'s): its setup is due. */
  worktree?: boolean;
};

/** A run of the checks asked for while a turn or other checks run (ADR-0018's `TurnRunningError` in the runner). */
export type Refuse = (message: string) => Error;

export class SessionChecks {
  /** Whether the required checks still wait to run on the starting state (ticket 02): a new session's, until its first run. */
  private baselineDue: boolean;
  /** Whether check results wait to be told to the model at the next turn (ticket 03, `checks.tellModel`). */
  private reportDue: boolean;
  /** The checks run since the last report, not as a baseline. */
  private readonly pendingChecks = new Set<string>();
  /** The checks running now (milestone nine), stopped by `interrupt`; undefined when none run. */
  private checking: AbortController | undefined;
  /** Checks run so far, for each permission prompt's id. */
  private checkCount = 0;
  /** Whether the worktree's setup (`worktrees.setup`) still waits to run, before the baseline: a new session's in a new worktree. */
  private setupDue: boolean;
  /** The setup's result, once it has run. */
  private setupRun: WorktreeSetupRun | undefined;
  /** A failed setup waits to be told to the model at the next turn. */
  private setupNoticeDue = false;

  /**
   * A new session runs its required checks on the starting state before its first turn (ticket 02); a continued
   * one has its own starting state in its record already, and is told at its first turn results it never was.
   */
  constructor(private readonly ctx: ChecksContext, earlier: readonly SessionEvent[] | undefined, access: Access | undefined, private readonly refuse: Refuse) {
    const checks = ctx.settings.settings.checks;
    // Not a read-only job's worker (ADR-0023): it changes nothing, so it runs no checks and is never asked.
    this.baselineDue = !earlier && access !== "read" && checks.baseline && checks.list.some((check) => check.required);
    // Only a worktree made for this session, when it starts: a continued session's worktree was set up at its start.
    this.setupDue = !earlier && ctx.worktree === true && ctx.settings.settings.worktrees.setup !== null;
    // Results the model was never told (the session ended first) are told at a continued session's first turn (ticket 03).
    this.reportDue = earlier !== undefined && checks.tellModel && checks.list.length > 0 && reportDueIn(earlier);
    if (this.reportDue && earlier) {
      for (let i = earlier.length - 1; i >= 0; i--) {
        const event = earlier[i]!;
        if (event.type === "checks_reported") break;
        if (event.type === "check_run" && !event.baseline) this.pendingChecks.add(String(event.name));
      }
    }
  }

  /** The checks this session runs: the settings' (milestone nine), read at its start. */
  get list(): readonly CheckConfig[] {
    return this.ctx.settings.settings.checks.list;
  }

  /** Whether checks run now. */
  get running(): boolean {
    return this.checking !== undefined;
  }

  /** Whether the baseline waits to run before the first turn. */
  get baselinePending(): boolean {
    return this.baselineDue;
  }

  /** Whether the worktree's setup waits to run before the first turn (and its baseline). */
  get setupPending(): boolean {
    return this.setupDue;
  }

  /** The worktree's setup as it ran; undefined before it has, or when none is configured. */
  get setupResult(): WorktreeSetupRun | undefined {
    return this.setupRun;
  }

  /**
   * Run the worktree's setup (`worktrees.setup`), once, before the baseline: decided as a shell call of its command
   * would be, run in the session's shell and folder, and recorded as `worktree_setup`. When it does not succeed, no
   * baseline runs (its failures would be the setup's, not the code's) and the model is told at its next turn.
   */
  async setup(): Promise<WorktreeSetupRun | undefined> {
    const { ctx } = this;
    const command = ctx.settings.settings.worktrees.setup;
    if (!this.setupDue || command === null) return undefined;
    this.setupDue = false;
    const timeoutSeconds = ctx.settings.settings.worktrees.setupTimeoutSeconds;
    const controller = new AbortController();
    this.checking = controller;
    let run: WorktreeSetupRun;
    try {
      const started = Date.now();
      const toolCallId = `setup-${ctx.record.sessionId}`;
      const args = { command, timeout: timeoutSeconds };
      const proposal = proposePrefix(command);
      const decision = await ctx.decide(
        {
          level: ctx.permissionLevel,
          ask: (description) =>
            ctx.emit({ type: "permission_asked", toolCallId, name: "shell", arguments: args, description: `${description}\n(the worktree's setup, worktrees.setup)`, ...(proposal ? { proposal } : {}) }),
          askPrefix: (proposal, problem) => ctx.emit({ type: "permission_prefix_asked", toolCallId, name: "shell", proposal, ...(problem ? { problem } : {}) }),
          readAnswer: ctx.readAnswer,
          question: toolCallId,
          rules: ctx.rules,
          signal: controller.signal,
          readOnly: ctx.readOnlyTools as Set<string>,
        },
        "shell",
        args,
      );
      ctx.emit({ type: "permission_decided", toolCallId, name: "shell", ...decision });
      const permission: WorktreeSetupRun["permission"] = decision;
      if (decision.decision === "denied" || controller.signal.aborted) {
        const skipped = decision.by === "interrupt" || controller.signal.aborted ? "interrupted" as const : "denied" as const;
        run = { command, timeoutSeconds, skipped, durationMs: Date.now() - started, ok: false, permission };
      } else {
        const store = ctx.outputStore(outputsDir(ctx.record.sessionId));
        const result = await runCheck({ command, timeoutSeconds }, ctx.cwd, { shell: ctx.shell, store, signal: controller.signal });
        run = {
          command,
          timeoutSeconds,
          ...(result.exitCode !== undefined ? { exitCode: result.exitCode } : {}),
          ...(result.timedOut ? { timedOut: true as const } : {}),
          ...(result.interrupted ? { skipped: "interrupted" as const } : {}),
          ...(result.missing ? { missing: true as const } : {}),
          durationMs: result.durationMs,
          outputRef: result.outputRef,
          tail: result.tail,
          ok: result.exitCode === 0 && !result.timedOut && !result.interrupted && !result.missing,
          permission,
        };
      }
    } finally {
      this.checking = undefined;
    }
    this.setupRun = run;
    ctx.record.append("worktree_setup", run);
    ctx.emit({ type: "worktree_setup", ...run });
    if (!run.ok) {
      // The baseline would record the setup's failure as the code's: none runs, and the verdict says there is none.
      this.baselineDue = false;
      this.setupNoticeDue = true;
    }
    return run;
  }

  /**
   * A failed setup told to the model (once, at the turn after it ran), recorded `by: "quartermaster"`,
   * `notice: "setup"`; undefined when there is nothing to tell.
   */
  setupNotice(): { text: string; fields: Record<string, unknown> } | undefined {
    if (!this.setupNoticeDue || !this.setupRun) return undefined;
    this.setupNoticeDue = false;
    const text = setupFailureText(this.setupRun);
    return text ? { text, fields: { by: "quartermaster", notice: "setup" } } : undefined;
  }

  /** Stop the checks running now (Ctrl+C between turns): each is recorded as interrupted. */
  interrupt(): "idle" | "already" | "interrupted" {
    if (!this.checking) return "idle";
    if (this.checking.signal.aborted) return "already";
    this.checking.abort();
    return "interrupted";
  }

  /** The verdict on the record as it stands (ticket 02), judged on this session's checks and known failures. */
  verdict(): Verdict {
    const { list, knownFailures } = this.ctx.settings.settings.checks;
    return this.ctx.ledger.verdict({ checks: list, knownFailures, head: this.ctx.repo ? headOf(this.ctx.cwd) : null });
  }

  /** The verdict as the app shows it (`verdictView`), from the ledger: the record is not read. */
  verdictView(): VerdictView {
    return this.ctx.ledger.view({}, this.verdict());
  }

  /**
   * The checks' results the model has not been told (ticket 03): at a turn's start, when checks ran since the
   * last report and `checks.tellModel` is on, `checks_reported` is recorded with the verdict as it stands, and
   * the notice to send, `by: "quartermaster"`, `notice: "checks"`, returned.
   */
  report(): { reported: ReportedVerdict; text: string; prompt: { text: string; fields: Record<string, unknown> } } | undefined {
    if (!this.reportDue) return undefined;
    this.reportDue = false;
    const reported = reportedVerdict(this.verdict());
    const { reasoning, level, levels } = this.ctx.thinking();
    if (this.ctx.settings.settings.adaptiveThinking && reasoning && level !== "off" &&
        reported.checks.some(check => this.pendingChecks.has(check.name) && check.required && check.outcome === "fail-new" && !check.reused)) {
      const next = levels.includes(level) && THINKING_LEVELS.slice(THINKING_LEVELS.indexOf(level) + 1).find(each => levels.includes(each));
      if (next) reported.boost = { from: level, to: next };
    }
    this.pendingChecks.clear();
    this.ctx.record.append("checks_reported", { verdict: reported });
    const text = checksNoticeText(reported);
    return { reported, text, prompt: { text, fields: { by: "quartermaster", notice: "checks" } } };
  }

  /** See `Session.runChecks`. */
  async run({ baselineOnly = false, afterTurn = false, names }: { baselineOnly?: boolean; afterTurn?: boolean; names?: readonly string[] } = {}): Promise<Verdict> {
    const { ctx } = this;
    if (ctx.ended()) throw new Error("the session has ended");
    if (ctx.turnRunning() || this.checking) throw this.refuse("a turn or checks are running; run the checks once they have ended");
    // `names`: a workflow stage's checks alone (milestone thirteen).
    let all = names ? this.list.filter((check) => names.includes(check.name)) : this.list;
    // Explicit verification, baselines and workflow claims always run their checks.
    if (afterTurn && !names && !baselineOnly && !this.baselineDue && all.some(check => check.autoIgnore?.length)) {
      const current = this.verdict();
      const reused = new Set(current.checks.filter(check => check.reused).map(check => check.name));
      all = all.filter(check => !reused.has(check.name));
      if (!all.length) return current;
    }
    const baseline = this.baselineDue ? all.filter((check) => check.required) : [];
    this.baselineDue = false;
    const rest = baselineOnly ? [] : all.filter((check) => !baseline.includes(check));
    const plan = [...baseline.map((check) => ({ check, baseline: true })), ...rest.map((check) => ({ check, baseline: false }))];
    const controller = new AbortController();
    this.checking = controller;
    ctx.emit({ type: "checks_started", names: plan.map(({ check }) => check.name), baseline: baseline.length > 0, ...(afterTurn ? { afterTurn: true as const } : {}) });
    try {
      // An explicit baseline setting has precedence. Agreement to spend the
      // time never grants permission for an individual command or browser call.
      const required = all.filter(check => check.required);
      const estimate = baseline.length && ctx.settings.sources["checks.baseline"] === "default"
        ? slowBaseline(ctx.cwd, baseline) : undefined;
      let skip = false;
      if (estimate && !controller.signal.aborted) {
        const toolCallId = "baseline-" + ctx.record.sessionId;
        const name = "baseline";
        const description = "Required checks took " + Math.ceil(estimate / 1000) + " seconds last time. Run a starting baseline? Skipping it limits comparison with existing failures.";
        const decision = await decide({
          level: "ask", signal: controller.signal, readAnswer: ctx.readAnswer, question: toolCallId,
          ask: () => ctx.emit({ type: "permission_asked", name, toolCallId, description, arguments: {} }),
        }, name, {});
        ctx.emit({ type: "permission_decided", name, toolCallId, ...decision });
        ctx.record.append("baseline_decided", { estimate, decision: decision.decision });
        skip = decision.decision !== "allowed";
      }
      let duration = 0;
      let measured = 0;
      for (const item of plan) {
        if (item.baseline && skip && baselineOnly) continue;
        const time = await this.runOne(item.check, item.baseline && !skip, controller.signal);
        if (item.check.required && time !== undefined) {
          duration += time;
          measured++;
        }
      }
      if (!names && measured === required.length) rememberBaseline(ctx.cwd, required, duration);
    } finally {
      this.checking = undefined;
    }
    // Told to the model at the next turn (ticket 03): any run but the baseline alone, when `checks.tellModel` is on.
    if (!baselineOnly && rest.length + baseline.length > 0 && ctx.settings.settings.checks.tellModel) this.reportDue = true;
    const found = this.verdict();
    ctx.ran(found);
    ctx.emit({ type: "checks_ended", ...(baselineOnly || afterTurn ? { withinTurn: true as const } : {}), verified: found.verified, whyNot: found.whyNot, checks: found.checks.map(({ name, required, outcome, words, tests }) => ({ name, required, outcome, words, ...(tests ? { tests } : {}) })) });
    return found;
  }

  /** One check: decided, run unless denied or stopped, and recorded. */
  private async runOne(check: CheckConfig, baseline: boolean, signal: AbortSignal): Promise<number | undefined> {
    const { ctx } = this;
    const started = Date.now();
    const toolCallId = `check-${++this.checkCount}-${ctx.record.sessionId}`;
    const { tool, args } = checkAction(check);
    let permission: CheckRun["permission"];
    if (signal.aborted) {
      permission = { decision: "denied", by: "interrupt", how: "asked" };
    } else {
      const proposal = check.visual ? undefined : proposePrefix(check.command);
      const decision = await ctx.decide(
        {
          level: ctx.permissionLevel,
          ask: (description) =>
            ctx.emit({ type: "permission_asked", toolCallId, name: tool, arguments: args, description: `${description}\n(the check "${check.name}")`, ...(proposal ? { proposal } : {}) }),
          askPrefix: (proposal, problem) => ctx.emit({ type: "permission_prefix_asked", toolCallId, name: tool, proposal, ...(problem ? { problem } : {}) }),
          readAnswer: ctx.readAnswer,
          question: toolCallId,
          rules: ctx.rules,
          signal,
          readOnly: ctx.readOnlyTools as Set<string>,
        },
        tool,
        args,
      );
      ctx.emit({ type: "permission_decided", toolCallId, name: tool, ...decision });
      permission = decision;
    }
    const head = ctx.repo ? headOf(ctx.cwd) : null;
    // The state it runs on, read as it starts: nothing else changes files between turns but the developer.
    const fileState = ctx.ledger.fileState(head);
    const dir = outputsDir(ctx.record.sessionId);
    const store = ctx.outputStore(dir);
    const concurrentJob = ctx.concurrentJob();
    const fields = await executeCheck(check, ctx.cwd, {
      started, shell: ctx.shell, store, dir, origins: ctx.browserOrigins,
      signal, head, fileState, baseline, permission,
    });
    if (concurrentJob) fields.concurrentJob = true;
    ctx.record.append("check_run", fields);
    if (!baseline) this.pendingChecks.add(check.name);
    ctx.emit({ type: "check_run", ...fields });
    return fields.skipped || fields.missing ? undefined : fields.durationMs;
  }
}
