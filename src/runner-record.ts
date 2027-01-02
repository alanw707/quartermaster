import { routeDigests } from "./bots.ts";
import type { PromptProvenance } from "./prompt-provenance.ts";
import { contextPolicy } from "./context/planner.ts";
import { UsageMeter } from "./cost.ts";
import { toolDefinitions } from "./tools/index.ts";
import { inheritedReports, recoverLeadReports } from "./workers/recover-lead.ts";
import { pendingReports } from "./runner-steering.ts";
import { SessionRecord } from "./record.ts";
import { markRunning } from "./running-mark.ts";
import { recordedSettings } from "./session-facts.ts";
import { TurnWarnings } from "./warnings.ts";
import type { SessionOptions } from "./session-options.ts";
import { alwaysOnSkills, recordedAlwaysOn, recordedSkill } from "./skills.ts";
import { SessionMemory } from "./memory/session.ts";
import { logicalTurns } from "./checkpoints/restore.ts";
import { CheckLedger } from "./checks/ledger.ts";
import { type RunnerContext } from "./runner-contract.ts";

export function startRecord(this: RunnerContext, options: SessionOptions, recorded: ReturnType<typeof recordedSettings> | undefined, memoryStart: ReturnType<SessionMemory["selectStartup"]> | undefined, sizes?: import("./agents/sizes.ts").AgentSizes) {
  const { continuing: earlier, connection } = options;
  const { chatOnly: chat, shell } = this;
  const { settings } = this.settings;
  // Before the record is created, so a broken price table leaves no empty session behind.
  this.meter = new UsageMeter({
    provider: connection.provider,
    model: connection.model.id,
    systemPrompt: this.systemPrompt,
    tools: toolDefinitions(this.tools),
    contextLimit: connection.contextLimit?.tokens,
  });
  this.warnings = new TurnWarnings(this.settings.settings.warnings, this.settings.settings.contextCap);
  this.handoffSettings = this.settings.settings.handoff;
  this.autoContinueCount = (options.startedFrom?.kind === undefined ? options.startedFrom?.autoContinueCount : undefined) ?? 0;
  if (earlier && recorded) {
    // Reopened, never rewritten (ADR-0003): the conversation, the turns and
    // the requests so far are read back from the record, and it is appended to.
    this.record = new SessionRecord(recorded.sessionId, (earlier.at(-1)?.seq ?? -1) + 1);
    this.ledger = new CheckLedger(earlier);
    this.ledger.follow(this.record);
    this.messages.push(...recorded.messages);
    this.context.resume(earlier);
    this.meter.carryOn(recorded.turns);
    this.promptChangedAfterTurn = earlier.findLastIndex(e => e.type === "skills_refreshed") > earlier.findLastIndex(e => e.type === "turn_usage");
    const completed = logicalTurns();
    for (const event of earlier) this.turns = completed(event);
    this.autoContinueCount = recorded.autoContinueCount;
    this.proposalCount = earlier.filter((event) => event.type === "improvement_proposal").length;
    // The Handoff texts resolved for this continuation are not listed here: a drafting turn records
    // its instruction's source and hash, and a rule-built Handoff its template's. The extensions are:
    // they are loaded afresh for the continuation, so their code may differ from `session_start`'s (ADR-0013).
    const unanswered = options.recovering ? this.answerCutOffCalls(earlier) : 0;
    if (options.recovering) this.meterCutOffTurn(earlier, unanswered);
    const recovered = options.recovering ? { recovered: { unanswered } } : {};
    this.record.append("session_resumed", { checks: this.settings.settings.checks, extensions: options.extensions.sources, ...recovered });
    if (this.bot?.name === "quartermaster") {
      const recoveredJobs = recoverLeadReports(this.record, earlier);
      this.workerNotes.push(...pendingReports([...inheritedReports(this.record, earlier), ...earlier, ...recoveredJobs], this.toolOutputCap));
    }
    if (!chat) this.recordWorkspace(earlier);
    markRunning(recorded.sessionId);
  } else {
    this.record = new SessionRecord(options.extensions.sessionId);
    this.ledger = new CheckLedger();
    this.ledger.follow(this.record);
    markRunning(this.record.sessionId);
    const startupMemory = this.prompts?.systemSpans.some(span => span.kind === "startup_memory")
      ? memoryStart!.recorded : { index: [], pinned: [] };
    this.record.append("session_start", {
      ...(chat ? { chatOnly: true } : {}),
      ...(this.bot ? { bot: this.bot.name, botRoutes: routeDigests(this.bot.routes) } : {}),
      sessionId: this.record.sessionId,
      cwd: this.cwd,
      provider: connection.provider,
      model: connection.model.id,
      // The wire format Pi speaks for this model, e.g. "anthropic-messages" or "openai-completions".
      wire: connection.model.api,
      ...(connection.contextLimit ? { contextLimit: connection.contextLimit } : {}),
      // The role its model was chosen for (milestone twelve), when one was.
      ...(options.role !== undefined ? { role: options.role } : {}),
      ...(options.workerRoute ? { workerProviders: options.workerRoute.providers } : {}),
      // The agent a worker was started as: enough to tell which file, and which tools it names.
      ...(options.agent ? { agent: { name: options.agent.name, strength: options.agent.strength, model: this.model.id, reason: options.workerRoute?.reason, skills: [...(this.agentSkills ?? [])], source: options.agent.source, hash: `sha256:${options.agent.hash.replace(/^sha256:/, "")}`, ...(options.agent.tools ? { tools: options.agent.tools } : {}) } } : {}),
      systemPrompt: this.systemPrompt,
      tools: toolDefinitions(this.tools),
      ...(sizes && { agentSizes: sizes }),
      skillLayout: this.prompts?.skillLayout,
      promptProvenance: {
        version: 1,
        system: this.prompts?.systemSpans ?? [],
        mcp: options.extensions.sources.some(source => source.name === "mcp" && source.layer === "builtin")
          ? options.extensions.tools.filter(tool => tool.by === "mcp").map(tool => ({ name: tool.name, server: tool.source }))
          : [],
      } satisfies PromptProvenance,
      // The tools behind the lookup (ADR-0014), so a continued session rebuilds the same lookup.
      ...(this.hiddenNames.length > 0 ? { lookup: this.hiddenNames } : {}),
      toolOutputCap: this.toolOutputCap,
      contextPolicy: settings.contextPolicy,
      previewRules: this.previewRules,
      ...(this.masking ? { masking: this.masking } : {}),
      ...(this.summarising ? { summarise: this.summarising } : {}),
      permissionLevel: this.permissionLevel,
      shell: this.shell.recorded,
      projectFiles: this.projectFiles,
      // Where every text the model reads came from (ADR-0012): each prompt file's path or "builtin",
      // the APPEND_SYSTEM.md files added, and the instruction files, in prompt order.
      // The prompt files the extensions read (ticket 07) are listed beside the session's own.
      prompts: { ...this.prompts?.sources, ...options.extensions.prompts },
      appendSystem: this.prompts?.appendSystem.map((prompt) => prompt.source) ?? [],
      instructionFiles: this.prompts?.instructions.map((file) => file.path) ?? [],
      // Every skill found, in clash order, with its file's hash (ticket 06); `{{skills}}` listed those not command-only.
      skills: this.prompts?.skills.map(recordedSkill) ?? [],
      // The skills whose bodies `systemPrompt` holds (issue #101), in order, with each file's hash; absent when none.
      ...(this.prompts?.alwaysOn.length ? { alwaysOnSkills: this.prompts.alwaysOn.map(recordedAlwaysOn) } : {}),
      // The settings in effect, fixed for the session (story 10), with a thinking level chosen at start (ADR-0018).
      settings: { ...this.settings.settings, thinking: this.thinking },
      // The memories `{{memory}}` listed and those whose bodies it pinned, by path and hash (ADR-0015).
      memory: startupMemory,
      // Which code ran (ADR-0013): each extension's name, file, layer and hash.
      extensions: options.extensions.sources,
      // The worktree made for it, with the commit it started from, so its leftovers can be told at its end (ticket 07).
      ...(options.worktree ? { worktree: options.worktree } : {}),
    });
    if (!chat) this.memory.commitStartup(startupMemory);
  }
}
