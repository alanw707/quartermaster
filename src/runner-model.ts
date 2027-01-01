import { fixedCharacters } from "./context/size.ts";
import { type AgentMessage } from "@mariozechner/pi-agent-core";
import { clampThinkingLevel, type Model } from "@mariozechner/pi-ai";
import { toolDefinitions } from "./tools/index.ts";
import { estimateRequest } from "./context/masking.ts";
import { connect as gatewayConnect, type Connection, type ContextLimit } from "./gateway.ts";
import { routeModel } from "./auto-model.ts";
import { type Objective, parseModelSpec, fallbacksFor, loggedIn, specText, type SwitchReason } from "./model-roles.ts";
import { type ThinkingSetting } from "./settings.ts";
import { type ProviderLimitError } from "./retry.ts";
import { cappedLimit } from "./handoff-settings.ts";
import { routeProblem } from "./agents/routing.ts";
import { type RunnerContext, type ModelChoice, SwitchRefused, TurnRunningError } from "./runner-contract.ts";

function workerModelProblem(session: RunnerContext, target: string): string | undefined {
  if (!session.access) return;
  const allowed = session.settings.settings.workers.allowedModels;
  if (!session.workerProviders) return allowed && !allowed.includes(target) ? "Model outside workers.allowedModels." : undefined;
  const spec = parseModelSpec(target);
  return "problem" in spec ? spec.problem : routeProblem(spec, session.workerProviders, allowed, session.agentSearch);
}

export function workerModelAllowed(this: RunnerContext, target: string): boolean {
  return !workerModelProblem(this, target);
}

export function assertWorkerModel(this: RunnerContext, connection: Connection): void {
  const problem = workerModelProblem(this, connection.provider + "/" + connection.model.id);
  if (problem) throw new SwitchRefused(problem);
}
export function keepModel(this: RunnerContext): void {
  if (this.objective) this.switchModel(this.connection, this.contextLimit ? { contextTokens: this.contextLimit.tokens } : {});
}

export async function chooseAutomatic(this: RunnerContext, draft: string, requested?: Objective): Promise<void> {
  const objective = requested ?? this.objective;
  if (!objective) return;
  if (this.current || this.ended) throw new SwitchRefused("Choose a model between turns.");
  const settings = this.settings.settings;
  if (settings.models.pin || this.access || !settings.models.auto?.length) {
    throw new SwitchRefused("Auto requires an unpinned main session and models.auto in your user settings.");
  }
  const revision = this.modelRevision;
  const turn = this.turns;
  const current = specText({ provider: this.connection.provider, model: this.model.id });
  const last = this.meter.turns.at(-1);
  const warm = !this.promptChangedAfterTurn && last?.model === this.model.id && last.provider === this.connection.provider;
  this.fixedChars ??= fixedCharacters(this.systemPrompt, toolDefinitions(this.tools));
  const context = estimateRequest(this.context.sent(this.messages), this.fixedChars);
  let pick;
  try {
    pick = routeModel(settings.models.auto, objective, {
      current, context: Math.max(context, warm ? last.context.tokens : 0),
      cached: warm && last.requests === 1 && !last.countedLocally ? last.tokens.cacheRead : 0,
      draft: Math.ceil(draft.length / 3), cap: settings.contextCap,
    });
  } catch (error) {
    throw new SwitchRefused(error instanceof Error ? error.message : String(error));
  }
  const { provider, model, required, ...evidence } = pick;
  const same = current === specText(pick);
  const connection = same ? this.connection : await (this.options.connect ?? gatewayConnect)(provider, model);
  if (this.modelRevision !== revision || turn !== this.turns || this.current || this.ended) {
    throw new SwitchRefused("The session changed while choosing a model. Try again.");
  }
  const limit = (same ? this.contextLimit?.tokens : undefined) ?? connection.contextLimit?.tokens ?? connection.contextWindows[0]?.tokens;
  if (connection.provider !== provider || connection.model.id !== model || !limit || required > cappedLimit(limit, settings.contextCap)) {
    throw new SwitchRefused("The selected model or context window is unavailable. Choose a model manually.");
  }
  const reason: SwitchReason = { kind: "auto", objective, ...evidence };
  if (same && !requested) {
    this.record.append("model_routed", { provider, model, reason, required });
  } else {
    this.switchModel(connection, same && this.contextLimit ? { contextTokens: this.contextLimit.tokens } : {}, reason);
  }
}

/**
 * Switch the provider, model, thinking level or context window from the next request on (ADR-0018),
 * recorded first as `model_changed`. `connection` is the gateway's for the new model (it may be the
 * same model); `thinking` must be one of its `thinkingLevels`, left out the current level as near as
 * the model allows; `contextLimit` one of its `contextWindows`, left out its default. The tool set,
 * system prompt and conversation stay as they are (ADR-0006). Refused while a turn runs
 * (`TurnRunningError`) and once the session has ended.
 */
export function switchModel(this: RunnerContext,
  connection: Connection,
  choice: { thinking?: ThinkingSetting; contextTokens?: number } = {},
  reason: SwitchReason = { kind: "developer" },
): ModelChoice {
  if (this.ended) throw new Error("the session has ended");
  if (this.current) throw new TurnRunningError("a turn is running; switch the model once it has ended");
  this.assertWorkerModel(connection);
  const levels = connection.thinkingLevels;
  if (choice.thinking !== undefined && !levels.includes(choice.thinking)) {
    throw new SwitchRefused(`${connection.model.id} takes thinking ${levels.join(", ")}, not ${choice.thinking}`);
  }
  let contextLimit = connection.contextLimit;
  if (choice.contextTokens !== undefined) {
    contextLimit = connection.contextWindows.find((window) => window.tokens === choice.contextTokens);
    if (!contextLimit) {
      const offered = connection.contextWindows.map((window) => window.tokens).join(", ");
      throw new SwitchRefused(`${connection.model.id} has no context window of ${choice.contextTokens} tokens${offered ? ` (it has ${offered})` : ""}`);
    }
  }
  const bound = contextLimit && connection.withContext ? connection.withContext(contextLimit) : connection;
  this.applySwitch(bound, contextLimit, choice.thinking, reason);
  return this.modelChoice;
}

/**
 * Record `model_changed` with its reason and send the next request to `connection`: `switchModel`'s between turns,
 * a fallback's within one (ADR-0026). Throws only when the new model's price table cannot be read; nothing is recorded then.
 */
export function applySwitch(this: RunnerContext, connection: Connection, contextLimit: ContextLimit | undefined, chosenThinking: ThinkingSetting | undefined, reason: SwitchReason): void {
  const thinking = chosenThinking ?? (connection.model.reasoning ? (clampThinkingLevel(connection.model, this.thinking) as ThinkingSetting) : "off");
  // The new price table first: one that cannot be read changes nothing.
  this.meter.switchTo({ provider: connection.provider, model: connection.model.id, ...(contextLimit ? { contextLimit: contextLimit.tokens } : {}) });
  const fields = {
    provider: connection.provider,
    model: connection.model.id,
    wire: connection.model.api,
    thinking,
    ...(contextLimit ? { contextLimit } : {}),
    reason,
  };
  // Recorded before any request goes to the new model (ADR-0003).
  this.record.append("model_changed", fields);
  this.connection = connection;
  this.model = connection.model;
  this.thinking = thinking;
  this.contextLimit = contextLimit;
  this.modelRevision++;
  this.objective = reason.kind === "auto" ? reason.objective : undefined;
  this.role = reason.kind === "role" ? reason.role : reason.kind === "fallback" ? reason.role : undefined;
  this.responses = this.watchConnection(connection);
  this.warnings.modelChanged();
  this.emit({ type: "model_changed", ...fields, thinkingLevels: connection.thinkingLevels, contextWindows: connection.contextWindows });
}


/**
 * Take the first fallback the settings list for the model in effect (or its role) on `limit` (ADR-0026): never to a
 * provider that is not logged in, nor to one already tried this turn. The part of the turn answered so far is
 * recorded as its own `turn_usage`, at the old model's prices, then `model_changed { reason: fallback }`.
 * False when none could be taken; why each listed one was not is said after the turn's failure.
 */
export async function fallBack(this: RunnerContext, limit: ProviderLimitError, tried: string[], history: readonly AgentMessage[], autoTurn: boolean, needsImages: boolean): Promise<boolean> {
  const from = { provider: this.connection.provider, model: this.model.id };
  if (autoTurn && this.settings.sources["models.fallbacks"] === "project") {
    this.fallbackNotes.push("Auto requires user-approved fallbacks");
    return false;
  }
  for (const to of fallbacksFor(from, this.role, limit.kind, this.settings.settings.models, tried)) {
    const target = specText(to);
    const problem = workerModelProblem(this, target);
    if (problem) {
      this.fallbackNotes.push(`The fallback ${target} was not used: ${problem.replace(/\.$/, "")}`);
      continue;
    }
    if (autoTurn && !this.settings.settings.models.auto?.some(entry => entry.model === target)) {
      this.fallbackNotes.push("The fallback is outside your Auto list");
      continue;
    }
    tried.push(target);
    if (!loggedIn(to.provider)) {
      this.fallbackNotes.push(`The fallback ${target} was not used: ${to.provider} is not logged in`);
      continue;
    }
    let connection: Connection;
    try {
      connection = await (this.options.connect ?? gatewayConnect)(to.provider, to.model);
    } catch (error) {
      this.fallbackNotes.push(`The fallback ${target} was not used: ${error instanceof Error ? error.message : String(error)}`);
      continue;
    }
    if (needsImages && !connection.model.input.includes("image")) {
      this.fallbackNotes.push(`The fallback ${target} does not support image attachments`);
      continue;
    }
    const limitTokens = connection.contextLimit?.tokens ?? connection.contextWindows[0]?.tokens;
    if (limitTokens !== undefined || autoTurn) {
      this.fixedChars ??= fixedCharacters(this.systemPrompt, toolDefinitions(this.tools));
      const needed = estimateRequest(this.context.sent(history), this.fixedChars);
      if (!limitTokens || needed >= cappedLimit(limitTokens, this.settings.settings.contextCap)) {
        this.fallbackNotes.push("The fallback " + target + " has insufficient or unknown context capacity");
        continue;
      }
    }
    await this.responses.settled();
    // Each part of the turn keeps its own provider and model (ADR-0018): what the old model answered is its own usage.
    const progress = this.meter.progress();
    const t = progress?.turn;
    if (t && t.input + t.output + t.cacheRead + t.cacheWrite > 0) {
      const usage = this.meter.endTurn();
      this.record.append("turn_usage", { ...usage, logicalTurn: this.turns, partialTurn: true });
      this.emit({ type: "turn_usage", usage, total: this.meter.total() });
      this.meter.startTurn(history);
    }
    const reason: SwitchReason = {
      kind: "fallback",
      from: specText(from),
      to: target,
      ...(to.role !== undefined ? { role: to.role } : {}),
      error: { kind: limit.kind, status: limit.status, message: limit.message },
    };
    try {
      this.applySwitch(connection, connection.contextLimit, undefined, reason);
    } catch (error) {
      this.fallbackNotes.push(`The fallback ${target} was not used: ${error instanceof Error ? error.message : String(error)}`);
      continue;
    }
    this.attempts.forget();
    return true;
  }
  return false;
}
