import { Type } from "@mariozechner/pi-ai";
import { commandWords } from "../command-words.ts";
import type { UndescribedTool } from "./context.ts";

/**
 * Jobs (milestone seven, ticket 05): a shell command still running at its
 * timeout is not stopped; it becomes a job of its session and runs on while
 * the model does something else. The `job` tool asks after it, waits for it,
 * or stops it. Jobs end with the session.
 */

/** How many jobs a session may have running at once. One more timeout stops its command, as before there were jobs. */
export const MAX_JOBS = 4;
/** Completed jobs remain pollable only in the recent activity window; running jobs are never removed. */
const RECENT_JOBS = 8;
/** Long scripts are already in the session record; the live job manager needs only a bounded label. */
const JOB_COMMAND_CHARS = 16_384;
/** The longest one `job` call waits, in seconds. */
export const MAX_JOB_WAIT = 600;
/** Characters of output kept for the next poll; of more, the oldest is dropped and the poll says so. */
const UNREAD_CHARS = 1_000_000;

type Job = {
  commandKey: string;
  resolved?: true;
  goalId?: string;
  id: number;
  command: string;
  /** What the command does, in the model's words (ADR-0034). */
  summary?: string;
  startedAt: number;
  lastOutputAt?: number;
  passed?: number;
  failed?: number;
  /** Output since the last poll, both pipes in the order it arrived. */
  unread: string;
  /** Characters dropped from the start of `unread`. */
  dropped: number;
  exitCode: number | undefined;
  endedAt: number | undefined;
  stopped: boolean;
  stopRequested: boolean;
  stopFailed?: boolean;
  advice?: string;
  ended: Promise<void>;
  kill(): void | Promise<void>;
  killSync?: () => void;
};

/** What the shell tool hands over when a command passes its timeout. */
export type Adopted = {
  initialOutput?: string;
  lastOutputAt?: number;
  command: string;
  summary?: string | undefined;
  startedAt: number;
  /** Resolves with the shell's exit code. */
  exited: Promise<number>;
  onExit?: (code: number) => string | undefined;
  /** Stops the shell and everything it started; rejects (or throws) when the stop request failed. */
  kill(): void | Promise<void>;
  /**
   * The same, done before it returns: what the session's end uses, as the process may exit right after it and a
   * stop still under way would be cut off with it, leaving the command running. Without it `kill` is used.
   */
  killSync?: () => void;
};

export type JobStatus = { resolved?: true; passed?: number; failed?: number; output?: string; lastOutputAt?: number; id: number; command: string; purpose?: string; startedAt: number; endedAt?: number; exitCode?: number; stopped: boolean };

/** What a job is for, in the words the conversation shows for the same command. No model call. */
export const jobPurpose = (command: string): string => commandWords(command) ?? "Shell task";

/** One session's jobs. */
export class Jobs {
  private owner?: { id: string };
  private readonly foreground = new Map<Promise<number>, string>();

  /** Ownership ends on delivery of developer chat or when this turn unwinds. */
  beginGoal(id: string) {
    const owner = this.owner = { id };
    return () => { if (this.owner === owner) this.owner = undefined; };
  }

  developerMessage() { this.owner = undefined; }

  restoreUnconfirmedExit(id: string) { this.lostExits.add(id); }

  /** A foreground shell may outlive the interrupt grace period without ever
   * becoming a job. Keep its confirmation independent of the turn lifetime. */
  watchForeground(exited: Promise<number>) {
    const id = this.owner?.id;
    if (!id) return;
    this.foreground.set(exited, id);
    void exited.then(() => this.foreground.delete(exited), () => {
      this.foreground.delete(exited);
      this.lostExits.add(id);
    });
    return id;
  }
  private readonly jobs = new Map<number, Job>();
  // Activity rotation must not turn a lost exit into confirmed cleanup.
  private readonly lostExits = new Set<string>();
  private next = 1;
  private readonly wake = new Set<() => void>();
  private steering = false;
  private readonly previews = new Map<number, string>();
  private publishTimer?: ReturnType<typeof setTimeout>;
  backgroundAfterMs?: number;
  onChange?: (jobs: JobStatus[]) => void;
  onOutcome?: (result: { job: number; exitCode?: number; stopped: boolean; resolved?: true }) => void;

  private record(job: Job) {
    this.onOutcome?.({ job: job.id, exitCode: job.exitCode, stopped: job.stopped, resolved: job.resolved });
  }

  /** Match the entire script, not the bounded display label. Never clear a concurrent failure. */
  succeeded(command: string, startedAt: number, goalId?: string) {
    if (!this.jobs.size) return;
    const key = Bun.SHA256.hash(command, "hex");
    let changed = false;
    for (const job of this.jobs.values()) {
      if (job.commandKey !== key || job.goalId !== goalId || job.endedAt === undefined || job.endedAt > startedAt ||
          job.resolved || job.stopped || job.exitCode === undefined || job.exitCode === 0) continue;
      job.resolved = true;
      this.record(job);
      changed = true;
    }
    if (changed) this.onChange?.(this.snapshot());
  }

  snapshot(): JobStatus[] {
    return [...this.jobs.values()]
      .map(({ id, command, summary, resolved, startedAt, lastOutputAt, endedAt, exitCode, stopped, passed, failed }) =>
        ({ id, ...(resolved && { resolved }), lastOutputAt, passed, failed, output: this.previews.get(id), command: command.split("\n")[0]!.slice(0, 180), purpose: summary ?? jobPurpose(command), startedAt, endedAt, exitCode, stopped }));
  }

  // An interrupt kills foreground processes. Steering only releases the wait.
  steer(pending: boolean) {
    this.steering = pending;
    if (pending) for (const notify of this.wake) notify();
  }

  yieldPoint(after?: number) {
    let notify!: () => void;
    const ready = new Promise<"yield">(resolve => { notify = () => resolve("yield"); });
    this.wake.add(notify);
    if (this.steering) notify();
    const timer = after === undefined ? undefined : setTimeout(notify, after);
    return { ready, close: () => { clearTimeout(timer); this.wake.delete(notify); } };
  }

  canAdopt() { return this.running().length < MAX_JOBS; }

  /** Drop completed jobs outside the activity window, and release their process/output closures. */
  private compact(): void {
    const ended = [...this.jobs.values()].filter(job => job.endedAt !== undefined);
    const keep = new Set(ended.slice(-RECENT_JOBS).map(job => job.id));
    for (const job of ended) {
      if (keep.has(job.id)) continue;
      job.unread = "";
      job.kill = () => {};
      job.killSync = undefined;
      this.jobs.delete(job.id);
      this.previews.delete(job.id);
    }
  }

  private running(): Job[] {
    return [...this.jobs.values()].filter((job) => job.endedAt === undefined);
  }

  /**
   * Take a running command as a job. Returns its id and where its later
   * output goes; undefined when `MAX_JOBS` are already running.
   */
  adopt(run: Adopted): { id: number; heard(piece: string): void } | undefined {
    if (this.running().length >= MAX_JOBS) return undefined;
    const job: Job = {
      id: this.next++,
      commandKey: Bun.SHA256.hash(run.command, "hex"),
      goalId: this.foreground.get(run.exited) ?? this.owner?.id,
      command: run.command.length > JOB_COMMAND_CHARS ? run.command.slice(0, JOB_COMMAND_CHARS) + "\n… [script truncated in job status]" : run.command,
      ...(run.summary?.trim() ? { summary: run.summary.replace(/\s+/g, " ").trim().slice(0, 100) } : {}),
      startedAt: run.startedAt,
      lastOutputAt: run.lastOutputAt,
      unread: "",
      dropped: 0,
      exitCode: undefined,
      endedAt: undefined,
      stopped: false,
      stopRequested: false,
      ended: Promise.resolve(),
      kill: run.kill,
      ...(run.killSync ? { killSync: run.killSync } : {}),
    };
    job.ended = run.exited.then(
      (code) => {
        job.exitCode = code;
        job.stopped = job.stopRequested && !job.stopFailed;
        if (!job.stopped && run.onExit) {
          const advice = run.onExit(code);
          if (advice) job.advice = advice;
        }
        job.endedAt = Date.now();
        job.kill = () => {};
        job.killSync = undefined;
        this.compact();
      },
      () => {
        if (job.goalId) this.lostExits.add(job.goalId);
        job.endedAt = Date.now();
        job.kill = () => {};
        job.killSync = undefined;
        this.compact();
      },
    );
    // Read only complete summary lines. Keep the last observed counts even
    // after the corresponding output scrolls out of the bounded preview.
    let partial = "";
    const observe = (piece: string) => {
      const lines = (partial + piece).split(/\r?\n/);
      partial = lines.pop()!.slice(-160);
      for (const line of lines) {
        const match = /^\s*(\d{1,9})\s+(pass|fail)(?:ed)?\s*$/.exec(line.replace(/\x1b\[[0-9;]*[A-Za-z]/g, ""));
        if (match) job[match[2] === "pass" ? "passed" : "failed"] = Number(match[1]);
      }
    };
    if (run.initialOutput) {
      observe(run.initialOutput);
      this.previews.set(job.id, run.initialOutput.slice(-500));
    }
    this.jobs.set(job.id, job);
    for (const id of this.previews.keys()) {
      if (id < this.next - 8 && this.jobs.get(id)?.endedAt) this.previews.delete(id);
    }
    this.onChange?.(this.snapshot());
    void job.ended.then(() => {
      this.record(job);
      if (job.exitCode === 0 && !job.stopRequested) this.succeeded(run.command, run.startedAt, job.goalId);
      this.onChange?.(this.snapshot());
    });
    return {
      id: job.id,
      heard: (piece) => {
        if (piece) { job.lastOutputAt = Date.now(); observe(piece); }
        if (this.onChange) {
          this.previews.set(job.id, ((this.previews.get(job.id) ?? "") + piece).slice(-500));
          this.publishTimer ??= setTimeout(() => {
            this.publishTimer = undefined;
            this.onChange?.(this.snapshot());
          }, 350);
        }
        job.unread += piece;
        if (job.unread.length > UNREAD_CHARS) {
          job.dropped += job.unread.length - UNREAD_CHARS;
          job.unread = job.unread.slice(-UNREAD_CHARS);
        }
      },
    };
  }

  /** A local window may still hold a job number from an earlier session process. */
  async stopOne(id: number, startedAt: number) {
    const job = this.jobs.get(id);
    if (!job || job.startedAt !== startedAt || job.endedAt !== undefined) return "inactive";
    if (job.stopRequested && !job.stopFailed) return "already";
    await requestStop(job);
    return job.stopFailed ? "failed" : "requested";
  }

  get(id: number): Job | undefined {
    return this.jobs.get(id);
  }

  /** Every job, as one line each, for a call that named none there is. */
  list(): string {
    const all = [...this.jobs.values()];
    return all.length === 0 ? "There are no jobs." : `Jobs: ${all.map((job) => `${job.id} (${statusOf(job)})`).join(", ")}.`;
  }

  async stopGoal(id: string, graceMs = 5000) {
    const jobs = this.running().filter(job => job.goalId === id);
    const confirmed = () => !this.lostExits.has(id) && ![...this.foreground.values()].includes(id);
    if (!jobs.length) return confirmed();
    await Promise.all(jobs.map((job) => requestStop(job, true)));
    let timer: ReturnType<typeof setTimeout>;
    const deadline = new Promise<void>(resolve => { timer = setTimeout(resolve, graceMs); });
    await Promise.race([Promise.all(jobs.map(job => job.ended)), deadline]).finally(() => clearTimeout(timer));
    return confirmed() && jobs.every(job => job.exitCode !== undefined);
  }

  /** Stop every running job: the session is ending, so each is stopped before this returns where it can be. */
  stopAll(): void {
    for (const job of this.running()) {
      if (job.stopRequested && !job.stopFailed) continue;
      if (!job.killSync) {
        void requestStop(job);
        continue;
      }
      job.stopRequested = true;
      try {
        job.killSync();
        job.stopFailed = false;
      } catch {
        // One failed request must not prevent cleanup of the other jobs.
        job.stopFailed = true;
      }
    }
  }
}

async function requestStop(job: Job, retry = false) {
  if (!retry && job.stopRequested && !job.stopFailed) return;
  job.stopRequested = true;
  try {
    // A kill that stops it at once settles the request before its exit is seen (`stopped` reads it there);
    // one under way is taken to succeed until it says otherwise, as the exit may come first.
    job.stopFailed = undefined;
    const pending = job.kill();
    if (pending) await pending;
    job.stopFailed = false;
  } catch {
    // One failed request must not prevent cleanup of the other jobs.
    job.stopFailed = true;
  }
}

const seconds = (job: Job) => Math.round(((job.endedAt ?? Date.now()) - job.startedAt) / 1000);

function statusOf(job: Job): string {
  if (job.endedAt === undefined && job.stopRequested) return job.stopFailed ? "stop failed; exit not confirmed" : "stop requested; exit not confirmed";
  if (job.endedAt !== undefined && job.exitCode === undefined) return "exit status unavailable; the command may still be running";
  if (job.endedAt === undefined) return `still running after ${seconds(job)} s`;
  if (job.stopped) return `stopped after ${seconds(job)} s`;
  return `exit code ${job.exitCode} after ${seconds(job)} s`;
}

const parameters = Type.Object({
  id: Type.Integer({ description: "Job number." }),
  wait: Type.Optional(Type.Integer({ minimum: 1, description: "Seconds to wait for it to end." })),
  stop: Type.Optional(Type.Boolean({ description: "Stop it." })),
});

/** What the wait is made of, replaceable in tests. */
export type JobTiming = { waitUnitMs?: number; stopGraceMs?: number };

export function jobTool(jobs: Jobs, timing: JobTiming = {}): UndescribedTool<typeof parameters> {
  const unit = timing.waitUnitMs ?? 1000;
  return {
    name: "job",
    readOnly: true,
    label: "Job",
    parameters,
    async execute(_id, { id, wait, stop }, signal) {
      const job = jobs.get(id);
      if (!job) throw new Error(`There is no job ${id}. ${jobs.list()}`);
      if (signal?.aborted) throw new Error("Job poll interrupted.");
      if (stop && job.endedAt === undefined) {
        await requestStop(job);
        // Its processes are being stopped; the pipes close a moment later.
        await Promise.race([job.ended, Bun.sleep(timing.stopGraceMs ?? 5000)]);
      } else if (wait !== undefined && job.endedAt === undefined) {
        // An interrupt of the turn ends the wait, not the job.
        let onAbort = () => {};
        const interrupted = new Promise<void>((resolve) => (onAbort = () => resolve()));
        signal?.addEventListener("abort", onAbort, { once: true });
        const point = jobs.yieldPoint(Math.min(wait, MAX_JOB_WAIT) * unit);
        try {
          await Promise.race([job.ended, point.ready, interrupted]);
        } finally {
          point.close();
          signal?.removeEventListener("abort", onAbort);
        }
      }
      // The shell has ended: give its last output a moment to arrive.
      if (job.endedAt !== undefined && Date.now() - job.endedAt < 100) await Bun.sleep(100);
      if (signal?.aborted) throw new Error("Job poll interrupted; unread output retained.");
      const output = job.unread;
      const dropped = job.dropped;
      job.unread = "";
      job.dropped = 0;
      let text = `Job ${job.id} (${job.command}): ${statusOf(job)}.\n`;
      if (job.advice) text += job.advice + "\n";
      if (dropped > 0) text += `\n[${dropped} earlier characters of output were not kept.]`;
      text += output ? `\n${output}` : "\n(no new output)";
      const running = job.endedAt === undefined;
      // Presentation only: elapsed time is not a change, but output (even the
      // literal text "(no new output)"), discarded output and stop requests are.
      const quiet = running && !signal?.aborted && !stop && !job.stopRequested && !job.advice && !dropped && !output;
      return { content: [{ type: "text", text }], details: {
        job: job.id, running,
        ...(job.exitCode !== undefined && !job.stopped ? { exitCode: job.exitCode } : {}),
        ...(running && job.stopRequested ? { stopRequested: true } : {}),
        ...(!running && job.exitCode === undefined ? { exitUnknown: true } : {}),
        ...(job.stopped ? { stopped: true } : {}),
        ...(quiet ? { quietPoll: true } : {}),
      } };
    },
  };
}
