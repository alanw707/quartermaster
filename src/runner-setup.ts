import { ContextPlanner, contextPolicy } from "./context/planner.ts";
import { HANDOFF_PAUSE } from "./studio.ts";
import { recoverRecordedRun } from "./run-record.ts";
import { Jobs, undescribedTools } from "./tools/index.ts";
import { outputsDir } from "./context/output-store.ts";
import { isProvider } from "./providers.ts";
import { modelInEffect } from "./model-switch.ts";
import { recordedBrief, recordedSettings, resolveSessionFacts, sessionSettings } from "./session-facts.ts";
import { loadRules, ruleBook } from "./permission-rules.ts";
import { familiesOn } from "./tools/registry.ts";
import { TOOL_NAMES, type ToolName } from "./settings.ts";
import type { SessionOptions } from "./session-options.ts";
import { loadSettings } from "./settings.ts";
import { skillExclusion } from "./tools/context.ts";
import { alwaysOnOf, alwaysOnSkills, BUILTIN_COMMANDS, discoverSkills, commandSkills, skillRoots } from "./skills.ts";
import { SessionMemory } from "./memory/session.ts";
import { CheckpointStore } from "./checkpoints/store.ts";
import { gitRepo } from "./checkpoints/git.ts";
import { SeenFiles } from "./checkpoints/seen.ts";
import { shellJournal } from "./checkpoints/shell-journal.ts";
import { scanShellTools, ShellScan } from "./checkpoints/shell-scan.ts";
import { BOT_TOOLS, botProfile, botTeam, isBot } from "./bots.ts";
import { agentToolPolicy, recordedAgentTools } from "./agents/tool-policy.ts";
import { agentChoices, leftOutNotice, loadAgents } from "./agents/profiles.ts";
import { isCodeTool } from "./code/tools.ts";
import { hasTypeScript } from "./code/typescript.ts";
import { discoverWorkflows } from "./workflows/file.ts";
import { browserWanted } from "./browser/tool.ts";
import { canSearch, WEB_SEARCH } from "./web/search.ts";
import { type RunnerContext } from "./runner-contract.ts";

export function setup(this: RunnerContext, options: SessionOptions) {
  // Retain projected state, not the full continuation record.
  const { continuing: _continuing, ...retained } = options;
  this.options = retained;
  this.jobs.onOutcome = result => { if (!this.ended) this.record.append("job_outcome", result); };
  if (options.onWorker) {
    // `QM_BACKGROUND_AFTER_MS` is for tests that need a long command to stay in the foreground on a slow machine.
    this.jobs.backgroundAfterMs = Number(process.env.QM_BACKGROUND_AFTER_MS) || 12000;
    this.jobs.onChange = jobs => { if (!this.ended) this.emit({ type: "background_jobs", jobs }); };
  }
  const { connection } = options;
  const earlier = options.continuing;
  const inherited = options.startedFrom?.kind === undefined ? options.startedFrom?.desktopRun : undefined;
  this.previousRun = earlier ? recoverRecordedRun(earlier)
    : inherited?.status === "paused" && inherited.note === HANDOFF_PAUSE
      ? { ...inherited, note: "Handoff complete. Review progress and resume when ready." }
      : inherited;
  const recorded = earlier ? recordedSettings(earlier) : undefined;
  const chat = this.chatOnly = earlier?.[0]?.chatOnly === true;
  if (chat && (options.extensions.sources.length || options.startedFrom || recorded?.tools.length)) throw new Error("A chat cannot inherit project capabilities");
  // First: a config file that cannot be used stops the session before anything is made.
  const loaded = chat ? loadSettings() : options.settings ?? loadSettings(recorded?.cwd ?? options.cwd);
  if (chat) loaded.settings.checks = { ...loaded.settings.checks, list: [] };
  // Keep session-scoped opt-ins fixed, including the interface inherited by workers.
  this.settings = sessionSettings(loaded, recorded);
  this.projectFiles = [...this.settings.projectFiles];
  // A rule file that cannot be used stops the session too; the project's, when there is one, is listed.
  // A worker uses its chief's rules, wherever it works (ticket 03).
  const rulesFolder = options.rulesFolder ?? recorded?.cwd ?? options.cwd;
  if (!chat) this.projectFiles.push(...loadRules(rulesFolder).projectFiles);
  this.rules = ruleBook(rulesFolder);
  // Then what it runs on (session-facts.ts): a continued session's as recorded, a new one's from its options and
  // settings; a shell that cannot be found stops the session here.
  const facts = resolveSessionFacts(
    { cwd: options.cwd, provider: connection.provider, model: connection.model.id, brief: options.startedFrom?.kind === "brief",
      ...(options.permissionLevel !== undefined ? { permissionLevel: options.permissionLevel } : {}),
      ...(options.thinking !== undefined ? { thinking: options.thinking } : {}),
      ...(options.toolOutputCap !== undefined ? { toolOutputCap: options.toolOutputCap } : {}) },
    recorded, this.settings, chat,
  );
  this.connection = connection;
  this.model = connection.model;
  this.contextLimit = connection.contextLimit;
  this.thinking = facts.thinking;
  this.role = earlier ? modelInEffect(earlier).role : options.role;
  this.cwd = facts.cwd;
  this.permissionLevel = facts.permissionLevel;
  const { settings } = this.settings;
  const shell = this.shell = facts.shell;
  this.toolOutputCap = facts.toolOutputCap;
  this.previewRules = facts.previewRules;
  this.masking = facts.masking;
  this.summarising = facts.summarising;
  this.context = new ContextPlanner(contextPolicy(this.masking, this.summarising, this.previewRules));
  // The tool set, fixed for the session (ADR-0006): the tools the settings leave on, or for a
  // continued session the tools it recorded, sent with their recorded definitions byte for byte.
  return { recorded, facts, chat };
}

export function prepareProject(this: RunnerContext, options: SessionOptions, { recorded, facts }: ReturnType<typeof setup>) {
  const { connection, continuing: earlier } = options;
  const { settings } = this.settings;
  const { shell } = this;
  const allOn = Object.fromEntries(TOOL_NAMES.map((name) => [name, true])) as Record<ToolName, boolean>;
  // Memory: the index brought up to date, and what a continued session has seen read from its record.
  const setupFolder = options.reviewFolder ?? this.cwd;
  this.memory = new SessionMemory({ cwd: setupFolder, ...settings.memory, ...(earlier ? { earlier } : {}) });
  this.disabledSkills = settings.skills.off;
  const found = discoverSkills(setupFolder, this.disabledSkills);
  const ordinarySkills = { ...found };
  const prior = earlier?.[0]?.agent;
  const selected = options.agent?.skills;
  const shared = new Set(options.sharedSkills);
  const always = settings.skills.alwaysOn.filter(name => !selected || (selected.length && !selected.includes("-" + name)));
  const startup = [...always, ...(options.agent?.loadSkills ?? [])];
  if (prior && typeof prior === "object" && "skills" in prior && Array.isArray(prior.skills)) {
    this.agentSkills = new Set(prior.skills.filter((name): name is string => typeof name === "string"));
  } else if (options.agent) {
    this.agentSkills = new Set(found.skills.filter(({ name }) => !selected || shared.has(name) || startup.includes(name) ||
      selected.includes(name) || (selected.includes("all") && !selected.includes("-" + name))).map(skill => skill.name));
  }
  if (this.agentSkills) found.skills = found.skills.filter(skill => this.agentSkills!.has(skill.name));
  const loading = recorded ? undefined : alwaysOnSkills(found.skills, startup, this.disabledSkills);
  const recordedAlwaysOnSkills = earlier ? alwaysOnOf(earlier) : [];
  this.alwaysOn = loading ? loading.skills.map(({ name, path, folder }) => ({ name, path, folder })) : recordedAlwaysOnSkills;
  this.outputRoot = outputsDir(recorded?.sessionId ?? options.extensions.sessionId);
  const readRoots = this.skillReadRoots = [...new Set([this.outputRoot, ...(recorded?.skillFolders ?? []), ...found.skills.map(skill => skill.folder), ...this.alwaysOnFolders()])];
  this.discoveredSkills = found.skills;
  const commands = commandSkills(found.skills, [...BUILTIN_COMMANDS, ...options.extensions.commands.map((command) => command.name)]);
  this.commandSkillList = commands.skills;
  // A new session's skipped skills are among its prompts' notices; a continued one has no prompts resolved.
  this.skillNotices = [...(recorded ? found.notices : []), ...(loading?.notices ?? []), ...commands.notices];
  // Which tool families the session has (tools/registry.ts): a continued session's exactly as its record
  // has them, a new one's by its settings and folder (ADR-0006). A worker (ADR-0023) is started from a brief,
  // or continued from a record that was; a read-only job's calls are decided at the read-only level (`checkPermission`).
  const brief = options.startedFrom?.kind === "brief" ? options.startedFrom : earlier ? recordedBrief(earlier) : undefined;
  const on = familiesOn({
    recorded,
    settings,
    worker: brief !== undefined,
    chief: !!options.onWorker,
    carriesWorkflow: options.startedFrom?.kind === undefined && options.startedFrom?.workflow !== undefined,
    memoryExists: () => this.memory.exists(),
    hasTypeScript: () => hasTypeScript(this.cwd),
    hasWorkflows: () => discoverWorkflows(setupFolder).workflows.length > 0,
    browserWanted: () => browserWanted(settings),
    canSearch: () => canSearch(connection),
    isCodeTool,
  });
  // The memory tools: a new session gets them when there is memory to find (ADR-0016); a continued
  // one may have recorded them, and only its recorded definitions are sent.
  const memoryTools = on.memory ? { memory: this.memory } : {};
  // Jobs (milestone seven): a new session has the `job` tool; a continued one only if it recorded it,
  // and without it a timed-out command is stopped, as when that session started (ADR-0006).
  const jobs = on.jobs ? { jobs: this.jobs } : {};
  // `result_search` (milestone 7B): a new session has it when `tools.result_search` is on; a continued one
  // is offered it and keeps it only if its record has it, as for the memory tools.
  const link = earlier ? earlier.find(e => e.type === "started_from") : options.startedFrom;
  const previousOutputSession = this.previewRules.includes("evidence") && link?.kind === undefined &&
    typeof link?.sessionId === "string" ? link.sessionId : undefined;
  const resultSearch = on.resultSearch ? { outputs: () => this.outputs(), previousOutputSession } : {};
  const toolInterface = facts.toolInterface;
  // The checkpoint store (milestone eight): one per project, a repository's worktrees sharing it.
  this.repo = gitRepo(this.cwd);
  this.checkpoints = CheckpointStore.forFolder(this.cwd, this.repo?.main);
  this.seen = earlier ? SeenFiles.fromRecord(earlier, this.cwd, facts.explainReads) : new SeenFiles(facts.explainReads);
  // In git, the shell and job tools scanned around each call (ticket 02; jobs: ADR-0021); `use_tool` calls the same object,
  // so the scan wraps them where they are made, behind the lookup too.
  this.shellScan = this.repo ? new ShellScan(this.cwd, this.repo, this.checkpoints,
    shellJournal(this.cwd, this.checkpoints, (toolCallId, checkpoint) => this.record.append("shell_checkpoint", { toolCallId, ...checkpoint }))) : undefined;
  const selectedBot = earlier ? earlier[0]?.bot : brief ? undefined : this.settings.bot;
  if (selectedBot !== undefined) {
    if (!isBot(selectedBot) || brief) throw new Error("Invalid bot session");
    this.bot = botProfile(selectedBot);
  }
  const setupShell = this.bot?.name === "quartermaster" && options.coordinate &&
    (recorded ? recorded.tools.some(tool => tool.name === "shell") || recorded.lookup?.includes("shell") : this.settings.setupShell);
  if (this.bot) this.settings.setupShell = !!setupShell;
  if (setupShell && this.bot && !recorded) {
    this.bot.persona.text += "\n\nThis folder has no Git commit. Write workers require one. For project setup such as cloning into an empty folder, use shell directly with the user's one-time approval. Never overwrite existing files. Once a commit exists, delegate changes normally.";
  }
  if (this.bot?.name === "quartermaster" && options.coordinate && !recorded) this.bot.persona.text += "\nFor an external file or directory, call read or ls with its absolute path to request one-time permission. For edits in another project, suggest Change folder.";
  const names = this.bot ? (setupShell ? [...BOT_TOOLS, "shell"] : BOT_TOOLS) : earlier ? recordedAgentTools(earlier[0]?.agent) : options.agent?.tools;
  const policy = agentToolPolicy(names, brief?.access === "read" && !!(options.agent || earlier?.[0]?.agent));
  this.agentSearch = names?.includes(WEB_SEARCH) ?? false;
  const enabled = recorded ? allOn : settings.tools;
  const restricted = { ...enabled };
  for (const name of TOOL_NAMES) restricted[name] = enabled[name] && policy.permits(name);
  const excludePath = this.agentSkills && skillExclusion(
    skillRoots(this.cwd).filter(root => root.layer === "project").map(root => root.path), () => this.discoveredSkills);
  const build = (tools: typeof restricted) => scanShellTools(
    undescribedTools(
      { cwd: this.cwd, outputCap: this.toolOutputCap, gitignore: settings.search.gitignore, ...(excludePath ? { excludePath } : {}), readRoots, takeOutside: (id, tool, path) => {
        const grant = this.outsideOnce;
        this.outsideOnce = undefined;
        return grant?.id === id && grant.tool === tool && grant.path === path;
      }, skills: () => this.discoveredSkills, checkpoints: { store: this.checkpoints, seen: this.seen } },
      { on: tools, shell, ...memoryTools, ...jobs, ...resultSearch, fileTool: toolInterface === "file" },
    ),
    this.shellScan,
  );
  const available = build(restricted).filter(policy.include);
  const ordinary = options.agent && !recorded ? () => ({
    available: build(enabled), found: ordinarySkills,
    loading: alwaysOnSkills(ordinarySkills.skills, settings.skills.alwaysOn, this.disabledSkills),
  }) : undefined;
  this.access = brief?.access;
  const providers = earlier?.[0]?.workerProviders ?? options.workerRoute?.providers;
  if (Array.isArray(providers)) this.workerProviders = providers.filter(isProvider);
  this.assertWorkerModel(connection);
  // Agents are found once, from the chief's folder, so a worker in a worktree gets what the chief was offered.
  const agents = !on.delegate || !settings.agents.enabled ? undefined
    : this.bot ? botTeam(this.bot, settings.agents.off)
    : loadAgents(setupFolder, options.extensions.agents, settings.skills.alwaysOn, settings.agents.off);
  if (agents) {
    const leftOut = agentChoices(agents.agents).leftOut;
    this.skillNotices.push(...agents.notices, ...(leftOut.length ? [leftOutNotice(leftOut)] : []));
    this.projectFiles.push(...agents.projectFiles);
  }
  return { on, policy, available, ordinary, agents, toolInterface, found, loading };
}
