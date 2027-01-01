import { type AgentTool } from "@mariozechner/pi-agent-core";
import { toolDefinitions } from "./tools/index.ts";
import type { SessionOptions } from "./session-options.ts";
import { pinsOnly } from "./prompts.ts";
import { BUILTIN_SOURCE } from "./lookup.ts";
import { coordinateTool } from "./coordinate.ts";
import { delegateTool } from "./workers/delegate.ts";
import { CodeTools } from "./code/tools.ts";
import { typescriptAdapter } from "./code/typescript.ts";
import { stageDoneTool } from "./workflows/tool.ts";
import { browserTool } from "./browser/tool.ts";
import { webSearchTool } from "./web/search.ts";
import { type RunnerContext } from "./runner-contract.ts";
import type { setup, prepareProject } from "./runner-setup.ts";

export function prepareFamilies(this: RunnerContext, options: SessionOptions, { on, policy, agents }: ReturnType<typeof prepareProject>, recorded: ReturnType<typeof setup>["recorded"], makeWorker: (opts: SessionOptions) => RunnerContext) {
  const { settings } = this.settings;
  // `delegate` (milestone ten): a chief's resident tool, last in the tool set but for `stage_done`. Never a worker's: one level.
  this.workerProfiles = agents?.agents ?? [];
  this.workerPromptChars = () => this.systemPrompt.length + JSON.stringify(toolDefinitions(this.tools)).length;
  if (options.liveLead) this.reservations = options.liveLead.reservations;
  const delegate = on.delegate && (!this.bot || agents?.agents.length || recorded)
    ? [
        delegateTool(() => ({
          sessionId: this.record.sessionId,
          agents: agents?.agents ?? [],
          promptChars: this.workerPromptChars(),
          skillNames: this.discoveredSkills.filter(skill => !skill.commandOnly).map(skill => skill.name),
          cwd: this.cwd,
          settings: this.settings,
          permissionLevel: this.permissionLevel,
          model: { provider: this.connection.provider, model: this.model.id },
          newSession: (workerOptions) => {
            const worker = makeWorker(workerOptions);
            // A worker spends its chief's allowance: it holds the gates in force when it starts,
            // and keeps reporting to them until it ends, so its last responses are still charged.
            for (const gate of this.admission.gates) worker.admission.gates.add(gate);
            // Told as soon as its record holds its start, so `qm serve`'s list shows it running (ticket 07).
            options.onWorker?.({ sessionId: worker.record.sessionId, record: worker.record.path });
            return worker;
          },
          emit: (event) => {
            if (event.type === "worker_started" && this.bot?.name === "quartermaster" && this.current)
              this.record.append("lead_dispatch", { job: event });
            this.emit(event);
          },
          ...(this.options.readAnswer ? { readAnswer: this.options.readAnswer } : {}),
          workers: this.workers,
          reserveJobs: count => {
            if (this.bot?.name !== "quartermaster" || !this.current) return;
            if (this.leadJobs + count > 4) throw Error("Ask the user before starting more than four jobs from one message.");
            this.leadJobs += count;
          },
          gate: this.options.promptGate ?? this.sharedGate,
          ...(this.admission.budget ? { budget: this.admission.budget } : {}),
        }), settings.models.roles, agents?.agents, !!this.bot,
          () => this.bot?.name === "quartermaster" && this.current
            ? (id, job) => this.trackGroup(id, job) : undefined, this.reservations),
      ]
    : [];
  const coordination = this.bot?.name === "quartermaster" && (recorded || (options.coordinate && on.delegate))
    ? [coordinateTool(options.coordinate)] : [];
  // A desktop chief's `delegate` lets a steer through while its workers run: they go on in the background.
  const steerableDelegate = options.onWorker && this.bot?.name !== "quartermaster"
    ? (tool: AgentTool<any>): AgentTool<any> => ({
        ...tool,
        execute: async (id, args, signal, update) => {
          const work = tool.execute(id, args, signal, update);
          if (!this.current) return work; // Studio owns manually assigned groups.
          const result = await this.waitOrSteer(work);
          if (result !== "yield") return result;
          this.trackGroup(id, work);
          return { content: [{ type: "text", text: "Workers continue in the background. Their reports will arrive automatically. Address the new direction now." }], details: { pending: true } };
        },
      })
    : undefined;
  // The code tools (milestone eleven; ADR-0025): resident, after the lookup's two, when the folder holds TypeScript at
  // start, unless `code.enabled` is off (ticket 05: the evaluation's "without").
  this.code = on.code
    ? new CodeTools({ cwd: this.cwd, adapter: typescriptAdapter(this.cwd), outputCap: this.toolOutputCap, checkpoints: { store: this.checkpoints, seen: this.seen } })
    : undefined;
  const allCode = this.code?.tools() ?? [];
  const code = allCode.filter(policy.include);
  // `stage_done` (milestone thirteen): a new session's when its folder has workflows or its Handoff carries one.
  const stageTools = on.stageDone && !this.bot ? [stageDoneTool(() => (summary) => this.flow.claim(summary))] : [];
  // `browser` (milestone fourteen, ADR-0029): resident, right before `delegate`, when the config approves origins or
  // has a visual check.
  const allBrowser = on.browser ? [browserTool(() => this.browserHost())] : [];
  const browser = allBrowser.filter(policy.include);
  // `web_search` (ADR-0031): resident, right after it, where the provider can search.
  const allWeb = on.web ? [webSearchTool((toolCallId, query, signal) => this.searchWeb(toolCallId, query, signal))] : [];
  const web = allWeb.filter(policy.include);
  // A new session's `{{memory}}`, fixed now; a continued one sends its recorded system prompt.
  const memoryStart = recorded ? undefined : this.memory.selectStartup(undefined, pinsOnly(options.reviewFolder ?? this.cwd, settings.memory));
  // Extension tools come after the built-ins, with their own descriptions (ticket 01; ticket 02 puts them behind the lookup).
  this.extensions = options.extensions;
  const allExtensions: AgentTool<any>[] = options.extensions.tools.filter(tool => !this.bot || (tool.name === "tasks" && tool.source === "builtin")).map(({ readOnly: _r, by: _b, core: _c, ...tool }) => tool);
  const extensionTools = allExtensions.filter(policy.include);
  const ordinary = { extensionTools: allExtensions, code: allCode, web: allWeb, browser: allBrowser };
  const sourceOf = (name: string) => options.extensions.tools.find((tool) => tool.name === name)?.source ?? BUILTIN_SOURCE;
  this.readOnlyTools = new Set(options.extensions.tools.filter((tool) => tool.readOnly).map((tool) => tool.name));
  const sourced = <T extends { name: string }>(tools: readonly T[]) => tools.map((tool) => ({ tool, source: sourceOf(tool.name) }));
  // Sources whose tools the first search lists (ticket 08): they join the lookup then, recorded as
  // `lookup_added`, so a continued session rebuilds the same lookup. A tool named like one sent is left out.
  const late = {
    sources: this.bot ? [] : options.extensions.toolSources.map((source) => ({
      name: source.name,
      list: async () =>
        (await source.list())
          .filter(policy.include)
          .filter((tool) => !this.tools.some((sent) => sent.name === tool.name))
          .map(({ readOnly, ...tool }) => {
            if (readOnly) this.readOnlyTools.add(tool.name);
            return { tool: tool as AgentTool<any>, source: source.name };
          }),
    })),
    added: (source: string, tools: { tool: { name: string } }[]) => {
      if (tools.length > 0) this.record.append("lookup_added", { source, tools: tools.map((entry) => entry.tool.name) });
    },
  };
  const lateNames = late.sources.map((source) => source.name);
  return { ordinary, code, browser, web, coordination, delegate, steerableDelegate, stageTools, extensionTools, sourced, late, lateNames, memoryStart };
}
