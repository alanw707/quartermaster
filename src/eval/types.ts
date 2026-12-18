/**
 * The types of an evaluation run's `run.json` and its estimate, apart from the modules that make them,
 * so a module that only reads runs (auto-model, the estimate) never imports the run itself
 * (scripts/check-imports.ts fails on any import cycle, type-only ones included).
 */
import type { CheckOutcome } from "../checks/verdict.ts";
import type { Tokens } from "../cost.ts";
import type { SettingKey, Settings } from "../settings.ts";
import type { CostSplit, TrialOutcome } from "./outcome.ts";

/**
 * The estimate before a paid evaluation run (milestone nine, ticket 07): from
 * earlier runs of the same tasks (the same `task.json`, by hash). Per task,
 * the latest earlier run on the same provider and model gives the mean cost of
 * a trial; when every task has one, the estimate is their sum times the
 * trials. Otherwise the cost is unknown, and earlier runs on any model give a
 * token count for the tasks they cover.
 */
export type Estimate = {
  /** The estimated cost, one entry per unit; null when unknown. */
  cost: CostSplit[] | null;
  /** Tasks with no earlier priced run on this provider and model. */
  unknown: string[];
  /** Tokens estimated from earlier runs on any model, and how many of the tasks they cover. */
  tokens: { count: number; tasks: number } | null;
};

/** What a check came to at the end of a trial, from the verdict. */
export type TrialCheck = { name: string; required: boolean; outcome: CheckOutcome; baseline?: "pass" | "fail" | "timeout" };

export type Trial = {
  task: string;
  /** The `task.json` the trial ran, by SHA-256. */
  taskHash: string;
  /** From 1. */
  trial: number;
  outcome: TrialOutcome;
  /** The outcome's reason in words. */
  why: string;
  /** The session's id and record; absent when no session started. */
  sessionId?: string;
  record?: string;
  /** The worktree's folder, and whether it was kept (`--keep`). */
  worktree?: string;
  kept: boolean;
  /** The setup command's result, when the task has one. */
  setup?: { exitCode?: number; timedOut?: true; durationMs: number; tail: string; outputRef: string };
  /** The verdict after the session; absent when the checks never ran. */
  verified?: boolean;
  whyNot?: string[];
  checks?: TrialCheck[];
  /** Distinct files the session changed. */
  filesChanged: number;
  /** Developer interventions: none in a headless run. */
  interventions: number;
  startedAt: string;
  /** The whole trial, worktree to removal; and the session alone (its turn, baseline checks included). */
  durationMs: number;
  sessionMs?: number;
  requests: number;
  tokens: Tokens;
  /** The cost split into input, output, cache reads and cache writes, per provider and unit, notional apart from billed. */
  cost: CostSplit[];
  /** Providers of turns with no price: the cost is then only part of the whole. */
  unpriced: string[];
  /** How many turns had no price (ticket 04); absent in runs before it. */
  unknownTurns?: number;
  /** Includes the chief and all started workers. Absent on old chief-only captures. */
  accounting?: { revision: string | null; models: string[]; complete: boolean; workers: number; retries: number };
  /** The settings the session ran on, as its `session_start` recorded them. */
  settings?: Settings;
};

export type RunFile = {
  /** The run.json format. */
  format: 1;
  id: string;
  label?: string;
  suite: string;
  provider: string;
  model: string;
  /** The harness that ran it: Quartermaster's version and commit. */
  harness: { version: string; commit: string };
  /**
   * The run's own settings; each trial's session settings are in its trial. `overrides`: the settings `--set` put
   * over every trial's (milestone eleven, ticket 05), by dotted key: `{ "code.enabled": false }` for a run without the code tools.
   */
  settings: { trials: number; permissionLevel: "yolo"; keep: boolean; overrides?: SettingOverrides };
  /** True when the provider is not on this machine, so the run costs money. */
  paid: boolean;
  /** The estimate given before a paid run; absent for a free run. */
  estimate?: Estimate;
  tasks: { name: string; hash: string; folder: string; repo: string; revision: string; checks: "task" | "project"; timeoutMinutes: number }[];
  startedAt: string;
  endedAt?: string;
  durationMs?: number;
  trials: Trial[];
  totals: { trials: number; outcomes: Record<TrialOutcome, number>; durationMs: number; requests: number; tokens: Tokens; cost: CostSplit[]; unpriced: string[]; unknownTurns?: number };
};

/** Settings by dotted key (`code.enabled`), each put over every trial's session settings. */
export type SettingOverrides = Partial<Record<SettingKey, unknown>>;
