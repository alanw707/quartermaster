#!/usr/bin/env bun
import { parseArgs } from "node:util";
import { defaultModel, OBJECTIVES, type Objective } from "./model-roles.ts";
import { printEvent } from "./cli-output.ts";
import { codexLogin } from "./codex-commands.ts";
import { copilotLogin, logout, models } from "./copilot-commands.ts";
import { setCredential } from "./credentials.ts";
import { API_KEY_PROVIDERS, connect, GatewayError, isApiKeyProvider, isProvider, PROVIDERS } from "./gateway.ts";
import { reprint, ReprintError } from "./reprint.ts";
import { LineReader } from "./input.ts";
import { SteeringInput, steersFromInput } from "./steer-input.ts";
import { askOnTerminal } from "./dialog-cli.ts";
import { handleInterrupts } from "./interrupt.ts";
import { isPermissionLevel, PERMISSION_LEVELS } from "./permissions.ts";
import { ConfigError, loadSettings, SETTING_KEYS, userConfigPath } from "./settings.ts";
import { commandLine, ExtensionCommandError, extensionsLine, loadExtensions, runExtensionCommand } from "./extensions.ts";
import { newSessionId, readRecord } from "./record.ts";
import { existsSync } from "node:fs";
import { Session, type AutoContinue } from "./runner.ts";
import { describeAutoContinueStop, describeTrigger } from "./handoff-settings.ts";
import {
  buildHandoffByRules,
  HandoffAlreadyStarted,
  readHandoff,
  requestHandoff,
  startedFromHandoffOf,
  startFromHandoff,
  type Handoff,
  type HandoffRequest,
} from "./handoff.ts";
import { chooseSettings, chooseStart, editText, showHandoff } from "./handoff-cli.ts";
import type { RunnerEvent } from "./events.ts";
import { serve } from "./serve/server.ts";
import { CannotContinue, continueSession } from "./continue.ts";
import { CannotDelete, deleteSession } from "./delete.ts";
import { replayCommand } from "./context/replay-command.ts";
import { chainCostTable } from "./chain.ts";
import { treeCostTable } from "./workers/tree-cost.ts";
import { costTable, listSessions } from "./sessions.ts";
import license from "../LICENSE" with { type: "text" };
import { versionLine } from "./version.ts";
import { updateCommand } from "./update-cli.ts";
import { MemoryIndex } from "./memory/index.ts";
import { worktreesListing } from "./worktrees-cli.ts";
import { changesCommand, restoreCommand, RestoreError } from "./restore-cli.ts";
import { evalCommand, EvalUsageError } from "./eval/cli.ts";
import { runEndLine, verifyCommand, VerifyError } from "./verify-cli.ts";
import { workflowCommand, workflowSteps } from "./workflows/cli.ts";

const USAGE = `qm, the Quartermaster command line

  qm login <provider>                      store an API key (${API_KEY_PROVIDERS.join(", ")})
  qm login copilot                         log in to Copilot with a device code
  qm login codex                           sign in with ChatGPT in the browser, for OpenAI's Codex models
  qm logout <provider>                     remove stored credentials (copilot, codex, ${API_KEY_PROVIDERS.join(", ")})
  qm models [copilot | codex]              list a provider's models and their context limits (default copilot)
  qm run --provider <name> --model <id>    start a session in the current folder (${PROVIDERS.join(", ")});
                                           either flag may be left out when config.json sets "provider" and "model"
      --permissions <level>                ask (default): ask before every write, edit and command;
                                           allow-edits: writes and edits go ahead, commands still ask;
                                           yolo: everything goes ahead, nothing is asked
                                           At a prompt, [a]lways saves a rule in .quartermaster/permissions.json;
                                           rules in QM_HOME's permissions.json apply everywhere
  qm run --from <session>                  start a new session from a past session's Handoff, if not yet started
  qm run --continue <session>              continue an ended session (not one ended by a Handoff) in the same record,
                                           on its recorded provider, model, folder and permission level
  qm config                                print the settings a session here would get, and where each came from:
                                           default, user (QM_HOME's config.json) or project (.quartermaster/config.json)
  qm license                               print the MIT license
  qm --version                             print the version and the commit it was built from
  qm request <session> <number>            print a request a past session sent, verified
  qm replay <session> [--off <rule>]       what a past session sent, and would have sent with other context rules,
            [--on <summariser>]            from its record and stored outputs alone (no tools, no provider), verified
            [--only <rule>]
            [--mask <share> | --summarise <share>] [--keep <n>]
  qm sessions                              list past sessions, newest first, with their cost
  qm sessions delete <session>             move a session's record to QM_HOME's trash/sessions (not a running
                                           session); empty that folder to remove records for good
  qm cost <session>                        print a past session's tokens and cost, turn by turn
  qm cost <session> --chain                the same for every session of its Session Chain, with totals per unit
  qm cost <session> --tree                 each session of its Session Tree (the chief and every worker) and the
                                           tree's totals per unit, notional apart from billed
  qm changes <session> [--turn N]          print the files a past session changed, turn by turn, with each change's diff
  qm restore <session> --turn N            undo a turn's changes to the files (or, with --file <path>, one file's),
      [--file <path> [--partial]] [--yes]  reverse-applying them onto the files as they are now: the plan is printed
                                           and asked about (--yes: not asked); a file changed since in the same
                                           lines stays untouched. --partial also restores matching hunks in one conflicted file.
                                           Exits 2 when any file was left alone
  qm verify <session> [--status]           run an ended session's checks in its folder, record each result in the
                                           session and print the verdict, beside each check's baseline (--status: print
                                           the verdict as recorded, running nothing). Exits 2 when not verified
  qm worktrees                             list the worktrees sessions were started in (QM_HOME's worktrees folder):
                                           branch, repository, session, and the commits and files left in each
  qm eval run <suite> [--model <[provider/]id>] run an evaluation suite (a folder of task folders, each with task.json):
      [--provider <name>] [--trials N]     each task's trials in clean worktrees at its revision, a headless session
      [--label <text>] [--keep] [--yes]    (yolo) sent its prompt, then its checks; each trial completed, failed,
      [--set <key>=<value>]...             false-claim, regression, timeout or error. Writes run.json under QM_HOME's
      [--out <folder>]                     evals/runs (--out: elsewhere). --keep keeps the worktrees. --set puts a
                                           setting over every trial's (code.enabled=false: no code tools), recorded
                                           in run.json. A paid provider's run prints an estimate and asks first
                                           (--yes: not asked)
  qm eval compare <baseline> <candidate>   compare two evaluation runs (each a run id, its folder or its run.json) as
      [--out <file.md>] [--any]            Markdown, per task and in total: outcomes, completion rate, time, tokens
                                           and cost, each trial linked to its session record. Tasks are matched by
                                           their task.json; runs of different suites are refused unless --any
  qm eval report <baseline> [<run>...]     the before/after report (milestone 7B) as Markdown: each change's run,
      [--estimate] [--min-trials N]        found by its --set settings, against the baseline (pass rate, cost per
      [--out <file.md>]                    verified task, tokens, errors, permissions) and the adoption decision;
                                           --estimate adds each change's replay estimate over the baseline's records
  qm eval estimate-changes <run>           each replay-able change (summarisers, masking) over a run's recorded
      [--change <name>]...                 sessions: tokens sent and with the change, verified, evidence lost
  qm serve [--port <n>]                    run the core for the desktop app on 127.0.0.1 until stdin closes
  qm update                                update Quartermaster when it was installed with npm install -g (the app
                                           must be closed); --check only says whether a newer version is out
  qm memory reindex                        rebuild the memory index (QM_HOME's index.db) from the memory files and
                                           session records, for the current folder's project
`;

/** The line `qm run` prints when a session starts at the yolo level. */
const YOLO_WARNING = "qm: warning: permission level yolo: every write, edit and command runs without asking.";

function fail(message: string): never {
  console.error(`qm: ${message}`);
  process.exit(1);
}

function requireProvider(name: string | undefined) {
  if (!name) fail(`name a provider: ${PROVIDERS.join(", ")}`);
  if (!isProvider(name)) fail(`unknown provider "${name}". Known: ${PROVIDERS.join(", ")}`);
  return name;
}

async function readLine(prompt: string): Promise<string | undefined> {
  if (process.stdin.isTTY) process.stdout.write(prompt);
  for await (const line of console) return line;
  return undefined;
}

async function login(args: string[]) {
  if (args[0] === "copilot") return copilotLogin(args.slice(1));
  if (args[0] === "codex") return codexLogin(args.slice(1));
  const provider = args[0];
  if (!provider) fail(`name a provider: copilot, codex, ${API_KEY_PROVIDERS.join(", ")}`);
  if (!isApiKeyProvider(provider)) fail(`unknown provider "${provider}". Known: copilot, codex, ${API_KEY_PROVIDERS.join(", ")}`);
  const key = (await readLine(`API key for ${provider}: `))?.trim();
  if (!key) fail("no key given");
  setCredential(provider, { kind: "api-key", key });
  console.log(`Stored the ${provider} API key.`);
}

async function run(args: string[]) {
  const { values } = parseArgs({
    args,
    options: {
      provider: { type: "string" },
      model: { type: "string" },
      "tool-output-cap": { type: "string" },
      permissions: { type: "string" },
      from: { type: "string" },
      continue: { type: "string" },
    },
  });
  const capText = values["tool-output-cap"];
  const toolOutputCap = capText === undefined ? undefined : Number(capText);
  if (toolOutputCap !== undefined && !(Number.isInteger(toolOutputCap) && toolOutputCap > 0)) {
    fail("--tool-output-cap takes a whole number of characters above zero");
  }

  // One reader for turns and permission answers, so neither takes the other's line.
  const input = new LineReader();
  const say = (text: string) => process.stderr.write(text);
  /** True while a Handoff is drafted: its reply is printed once, whole, by `showHandoff`, not streamed as well. */
  let drafting = false;
  // Lines typed during a turn steer it (ticket 05); `session` is read when a line comes, as a Handoff can replace it.
  const steering = steersFromInput() ? new SteeringInput(input, () => session.queue, say) : undefined;
  const onEvent = (event: RunnerEvent) => {
    steering?.hear(event);
    if (drafting && event.type === "text_delta") return;
    printEvent(event, (text) => process.stdout.write(text), say);
    // An extension's dialog (ticket 04): asked on the terminal, one at a time in the order asked,
    // the answer given back to the session. One the session's end answered meanwhile stops reading
    // (its line stays for whoever asks next) and is not answered again.
    if (event.type === "dialog_asked") {
      // The prompt waiting for the next message gives way: the dialog reads first (see `nextLine`).
      promptRead?.abort();
      const stop = new AbortController();
      dialogReads.set(event.dialogId, stop);
      terminalDialogs = terminalDialogs.then(async () => {
        const answer = stop.signal.aborted ? undefined : await askOnTerminal(event, input, (text) => process.stdout.write(text), stop.signal);
        dialogReads.delete(event.dialogId);
        if (!stop.signal.aborted) session.extensions.dialogs.answer(event.dialogId, answer);
      });
    }
    if (event.type === "dialog_answered") dialogReads.get(event.dialogId)?.abort();
  };
  /** The terminal's dialogs, asked one after another; and the read of each not yet answered, by id. */
  let terminalDialogs = Promise.resolve();
  const dialogReads = new Map<string, AbortController>();
  const readAnswer = (signal?: AbortSignal) => input.next(signal);
  /**
   * Turns an extension started (`sendMessage` with `triggerTurn`, ticket 03), one after another. They
   * run while the prompt waits; a line typed meanwhile waits for them (`nextLine`).
   */
  let extensionTurns = Promise.resolve();
  const startTurn = (run: () => Promise<boolean>) => {
    extensionTurns = extensionTurns
      .then(() => (steering ? steering.during(run) : run()))
      .then(
        () => {},
        (error) => {
          say(`qm: a turn an extension started failed: ${(error as Error).message ?? error}
`);
        },
      );
  };
  /** The prompt's read of the next message, while it waits; a dialog asked meanwhile stops it. */
  let promptRead: AbortController | undefined;
  /**
   * The developer's next message. Turns an extension started and dialogs (ticket 04) come first: they
   * read the same input, so the prompt reads only when neither is waiting, and gives way when a dialog
   * is asked while it reads (an event handler may ask one without awaiting it). The line is not lost.
   */
  const nextLine = async (): Promise<string | undefined> => {
    for (;;) {
      let turns, dialogs;
      do {
        turns = extensionTurns;
        dialogs = terminalDialogs;
        await Promise.all([turns, dialogs]);
      } while (turns !== extensionTurns || dialogs !== terminalDialogs);
      const reading = new AbortController();
      promptRead = reading;
      const line = await input.next(reading.signal);
      promptRead = undefined;
      if (!reading.signal.aborted) return line;
    }
  };
  let session!: Session;
  let interrupts!: ReturnType<typeof handleInterrupts>;
  const announce = (provider: string, model: string, cwd: string) => {
    console.error(`Session ${session.record.sessionId} (${provider}, ${model}) in ${cwd}`);
    console.error(`Record: ${session.record.path}`);
    // Every folder is trusted, so a project's files apply without asking; this line says when any did.
    if (session.projectFiles.length > 0) console.error(`Project files: ${session.projectFiles.join(", ")}`);
    const extensions = extensionsLine(session.extensions.sources);
    if (extensions) console.error(extensions);
    for (const notice of session.settings.notices) console.error(`qm: ${notice}`);
    for (const notice of session.prompts?.notices ?? []) console.error(`qm: ${notice}`);
    for (const notice of session.skillNotices) console.error(`qm: ${notice}`);
    for (const notice of session.memory.notices) console.error(`qm: ${notice}`);
    if (session.permissionLevel === "yolo") console.error(YOLO_WARNING);
    if (session.handoffTriggerUnavailable) {
      console.error(`qm: the context limit of ${model} is unknown, so the automatic Handoff is off; /handoff still works.`);
    }
  };

  /**
   * Show a Handoff and offer `[s]tart · [e]dit · [q]uit`; on start, ask the
   * new session's settings and start it, running its first turn. False when
   * the developer quits (or input ends) and no session was started. With
   * `autoContinueCount` (auto-continue), nothing is asked: the new session
   * starts at once on the Handoff's settings, with the Handoff as drafted.
   */
  const offerStart = async (handoff: Handoff, autoContinueCount?: number): Promise<boolean> => {
    // The Handoff as recorded: what the new session will be sent, whatever streamed before it.
    let text = handoff.text;
    showHandoff(text, handoff.drafted === "rules");
    let settings;
    if (autoContinueCount !== undefined) {
      const { provider, model, cwd, permissionLevel } = handoff;
      settings = { provider, model, cwd, permissionLevel, autoContinueCount };
    } else {
      for (let choice = await chooseStart(input); choice !== "start"; choice = await chooseStart(input)) {
        if (choice === "quit") return false;
        text = await editText(text);
        showHandoff(text, handoff.drafted === "rules");
      }
      settings = await chooseSettings(handoff, input);
      if (!settings) return false;
    }
    let started;
    try {
      started = await startFromHandoff(handoff, { onEvent, readAnswer, startTurn, text, ...settings, ...(toolOutputCap !== undefined ? { toolOutputCap } : {}) });
    } catch (error) {
      if (error instanceof HandoffAlreadyStarted) fail(error.message);
      if (error instanceof ConfigError) fail(`${error.message}
qm: the Handoff is not started; start it later with qm run --from ${handoff.sessionId}`);
      // The Handoff stays unstarted: it can be started later.
      if (error instanceof GatewayError) fail(`${error.message}
qm: the Handoff is not started; start it later with qm run --from ${handoff.sessionId}`);
      throw error;
    }
    session = started.session;
    interrupts = handleInterrupts(session, say);
    announce(settings.provider, settings.model, settings.cwd);
    console.error(`Started from the Handoff of session ${handoff.sessionId}.`);
    await started.firstTurn;
    return true;
  };

  if (values.continue !== undefined) {
    if (values.from !== undefined || values.provider !== undefined || values.model !== undefined || values.permissions !== undefined || capText !== undefined) {
      fail("--continue runs on with the session's recorded provider, model, permission level and tool output cap; give it alone");
    }
    try {
      session = await continueSession(values.continue, { onEvent, readAnswer, startTurn });
    } catch (error) {
      if (error instanceof CannotContinue || error instanceof GatewayError) fail(error.message);
      throw error;
    }
    interrupts = handleInterrupts(session, say);
    const { provider, model, cwd } = session.runsOn;
    announce(provider, model, cwd);
    console.error(`Continued: new turns go into the same record, after the break.`);
  } else if (values.from !== undefined) {
    if (values.provider !== undefined || values.model !== undefined || values.permissions !== undefined) {
      fail("--from starts with the Handoff's settings; choose the provider, model and permission level when starting");
    }
    let handoff;
    try {
      handoff = readHandoff(values.from);
    } catch (error) {
      if (error instanceof ReprintError) fail(error.message);
      throw error;
    }
    if (!handoff) fail(`session ${values.from} has no Handoff to start from`);
    // Refused before anything is asked; `startFromHandoff` checks again when it starts.
    const already = startedFromHandoffOf(handoff.sessionId);
    if (already !== undefined) fail(new HandoffAlreadyStarted(handoff.sessionId, already).message);
    if (!(await offerStart(handoff))) return;
  } else {
    const cwd = process.cwd();
    let loaded;
    try {
      loaded = loadSettings(cwd);
    } catch (error) {
      if (error instanceof ConfigError) fail(error.message);
      throw error;
    }
    const { settings } = loaded;
    // Flags win; a setting fills in what they leave out.
    const permissionLevel = values.permissions ?? settings.permissionLevel;
    if (!isPermissionLevel(permissionLevel)) fail(`unknown permission level "${permissionLevel}". Known: ${PERMISSION_LEVELS.join(", ")}`);
    // With neither flag, the settings choose (milestone twelve, ADR-0026): the pin, else the implement role, else provider and model.
    const routed = values.provider === undefined && values.model === undefined ? defaultModel(settings) : undefined;
    if (values.provider === undefined && settings.provider === null && !routed) {
      fail(`name a provider with --provider, or set "provider" in ${userConfigPath()}: ${PROVIDERS.join(", ")}`);
    }
    const provider = routed?.provider ?? requireProvider(values.provider ?? settings.provider ?? undefined);
    // The default model belongs to the default provider: another provider named by flag does not take it.
    const model = routed?.model ?? values.model ?? (settings.provider === null || settings.provider === provider ? settings.model : null);
    if (!model) fail(`name a model with --model, or set "model" in ${userConfigPath()}`);
    let connection;
    try {
      connection = await connect(provider, model);
    } catch (error) {
      if (error instanceof GatewayError) fail(error.message);
      throw error;
    }
    try {
      const extensions = await loadExtensions({ cwd, settings: loaded, model: connection.model.id, sessionId: newSessionId() });
      session = new Session({ connection, cwd, onEvent, toolOutputCap, permissionLevel, readAnswer, startTurn, settings: loaded, extensions, ...(routed?.role ? { role: routed.role } : {}) });
    } catch (error) {
      // A setting that cannot be applied, such as `shell: "bash"` without Git Bash.
      if (error instanceof ConfigError) fail(error.message);
      throw error;
    }
    interrupts = handleInterrupts(session, say);
    announce(provider, model, cwd);
  }

  /**
   * Draft a Handoff and, if the developer says so, start a new session from
   * it. `quit` when they leave; `carry_on` when no Handoff was drafted or a
   * new session was started, whose first turn has run. An `automatic`
   * Handoff (the trigger) starts at once when auto-continue allows it; an
   * `asked` one (`/handoff`) always waits for the developer.
   */
  const handOff = async (why: "automatic" | "asked"): Promise<"quit" | "carry_on"> => {
    // Read before the session ends: the old session holds the count so far.
    const auto: AutoContinue = why === "automatic" ? session.autoContinueDecision : { do: "wait" };
    // The automatic trigger has said it is drafting; `/handoff` and a retry say it here.
    let said = why === "automatic";
    const draft = async () => {
      if (!said) console.error("qm: drafting a Handoff (Ctrl+C stops it).");
      said = false;
      drafting = true;
      try {
        return await requestHandoff(session);
      } finally {
        drafting = false;
      }
    };
    let request = await draft();
    // Any failure but the context limit (which the core answers with the rules), or a reply
    // with no text: the developer chooses.
    let rulesChosen = false;
    while (!request.ok && request.reason !== "interrupted") {
      const choice = await chooseAfterFailure(input);
      if (choice === "retry") request = await draft();
      else if (choice === "rules") {
        rulesChosen = true;
        request = { ok: true, handoff: buildHandoffByRules(session) };
      } else break;
    }
    if (!request.ok) {
      console.error(`qm: no Handoff was drafted (${NO_HANDOFF[request.reason]}); the session carries on.`);
      return "carry_on";
    }
    const { handoff } = request;
    // The session has ended: Ctrl+C from here on is the default, which quits.
    interrupts.stop();
    console.error(
      handoff.drafted === "rules"
        ? `qm: Handoff built by fixed rules from the record${rulesChosen ? "" : " (the drafting request failed at the context limit)"}; ` +
            `Decisions made, Next steps and Open questions are left empty. Session ${handoff.sessionId} ended.`
        : `qm: Handoff drafted; session ${handoff.sessionId} ended.`,
    );
    if (auto.do === "start") {
      console.error(`qm: auto-continue: starting a new session from the Handoff (${auto.count} of ${auto.limit} in a row).`);
    } else if (auto.do === "limit") {
      console.error(`qm: ${describeAutoContinueStop(auto.limit)}`);
    }
    return (await offerStart(handoff, auto.do === "start" ? auto.count : undefined)) ? "carry_on" : "quit";
  };

  // A session started from a Handoff with a gate pending asks it before the first prompt (ticket 05).
  await workflowSteps(session, input);
  if (process.stdin.isTTY) process.stdout.write("> ");
  for (let line = await nextLine(); line !== undefined; line = await nextLine()) {
    interrupts.lineEntered();
    const text = line.trim();
    if (text === "/exit") break;
    // A skill run as a command (ticket 06): `/name args`, for a skill no built-in command shadows.
    const skill = /^\/([a-z0-9-]+)(?:\s+([\s\S]*))?$/.exec(text);
    const extensionCommand = commandLine(text, session.extensions.commands);
    if (text === "/handoff") {
      if ((await handOff("asked")) === "quit") return;
    } else if (text === "/auto" || text.startsWith("/auto ")) {
      const objective = text.slice(5).trim() as Objective;
      if (text === "/auto off") session.keepModel();
      else if (!OBJECTIVES.includes(objective)) console.error("qm: choose /auto economy, /auto balanced, /auto quality or /auto off");
      else {
        try { await session.chooseAutomatic("", objective); }
        catch (error) { console.error("qm: " + (error as Error).message); }
      }
    } else if (text === "/verify") {
      // Milestone nine: the checks, each result and the verdict printed as their events come.
      await session.runChecks();
    } else if (text === "/workflow" || text.startsWith("/workflow ")) {
      // Milestone thirteen: list, start or stop a workflow; its gate is asked below.
      await workflowCommand(session, text.slice("/workflow".length).trim(), text);
    } else if (extensionCommand) {
      // An extension's command (ticket 01): run, its text printed; nothing is sent to the model.
      try {
        const output = await runExtensionCommand(extensionCommand.command, extensionCommand.argument, session.extensions);
        if (output !== undefined) console.log(output);
      } catch (error) {
        if (!(error instanceof ExtensionCommandError)) throw error;
        console.error(`qm: ${error.message}`);
      }
    } else if (skill && session.skills.some((s) => s.name === skill[1])) {
      await session.runSkill(skill[1]!, skill[2] ?? "", text);
    } else if (text) {
      if (session.modelChoice.auto) {
        try { await session.chooseAutomatic(text); }
        catch (error) { console.error("qm: " + (error as Error).message); continue; }
      }
      await (steering ? steering.during(() => session.turn(text)) : session.turn(text));
    }
    // Milestone thirteen: a gate waiting is asked, and a stage due is run, before anything else.
    await workflowSteps(session, input);
    // The automatic trigger, between turns only: the last turn ended at or past
    // handoff.contextShare. A new session's first turn can reach it too.
    for (let due = session.handoffDue; due; due = session.handoffDue) {
      console.error(`qm: ${describeTrigger(due)}: drafting a Handoff.`);
      if ((await handOff("automatic")) === "quit") return;
      // The session started from it may carry a pending gate (ticket 05).
      await workflowSteps(session, input);
    }
    if (process.stdin.isTTY) process.stdout.write("> ");
  }
  // An extension's turn still running ends first; then `session_ending` may run one more (ticket 03).
  await extensionTurns;
  await session.ending("user_exit");
  // Milestone nine: a session that changed files ends with its verdict.
  const verdictLine = runEndLine(readRecord(session.record.path, () => {}), session.verdict());
  if (verdictLine) console.error(verdictLine);
  session.end("user_exit");
}

/**
 * `qm config`: the settings a session started in the current folder would
 * get, each with its value and source, then the files read and any unknown
 * keys (kept, with no effect).
 */
function config(args: string[]) {
  if (args.length > 0) fail("usage: qm config");
  let loaded;
  try {
    loaded = loadSettings(process.cwd());
  } catch (error) {
    if (error instanceof ConfigError) fail(error.message);
    throw error;
  }
  const { settings, sources, files, unknown, notices } = loaded;
  const valueOf = (key: string) => key.split(".").reduce<any>((at, part) => at[part], settings);
  const width = Math.max(...SETTING_KEYS.map((key) => key.length));
  const lines = SETTING_KEYS.map((key) => `${key.padEnd(width)}  ${JSON.stringify(valueOf(key))}  (${sources[key]})`);
  const present = (file: string) => (existsSync(file) ? "" : " (none)");
  lines.push("", `user:    ${files.user}${present(files.user)}`, `project: ${files.project}${present(files.project!)}`);
  if (unknown.length > 0) {
    lines.push("", "unknown keys, kept and with no effect:");
    for (const { key, value, source } of unknown) lines.push(`${key}  ${JSON.stringify(value)}  (${source})`);
  }
  console.log(lines.join("\n"));
  for (const notice of notices) console.error(`qm: ${notice}`);
}

/** Why `/handoff` drafted nothing, as `qm run` says it. */
const NO_HANDOFF: Record<Exclude<HandoffRequest, { ok: true }>["reason"], string> = {
  failed: "the drafting request failed",
  interrupted: "the drafting turn was interrupted",
  no_text: "the reply had no text",
};

/**
 * After a drafting request failed (not at the context limit), with its retries, or its reply had no text:
 * `[r]etry drafting · [b]uild by fixed rules`. Input ending is undefined: no Handoff.
 */
async function chooseAfterFailure(input: LineReader): Promise<"retry" | "rules" | undefined> {
  while (true) {
    process.stdout.write("\n[r]etry drafting · [b]uild by fixed rules ");
    const answer = (await input.next())?.trim().toLowerCase();
    if (answer === undefined) return undefined;
    if (answer === "r" || answer === "retry") return "retry";
    if (answer === "b" || answer === "build") return "rules";
  }
}

const [command, ...rest] = process.argv.slice(2);
switch (command) {
  case "login":
    await login(rest);
    break;
  case "logout":
    logout(rest);
    break;
  case "models":
    await models(rest);
    break;
  case "run":
    await run(rest);
    break;
  case "config":
    config(rest);
    break;
  case "serve": {
    const { values } = parseArgs({ args: rest, options: { port: { type: "string" } } });
    const port = values.port === undefined ? 0 : Number(values.port);
    if (!(Number.isInteger(port) && port >= 0 && port < 65536)) fail("--port takes a port number");
    await serve({ port });
    break;
  }
  case "update":
    process.exit(await updateCommand(rest));
  case "license":
    console.log(license.trim());
    break;
  case "version":
  case "--version":
    console.log(versionLine());
    break;
  case "replay":
    try {
      process.exit(await replayCommand(rest));
    } catch (error) {
      if (error instanceof ReprintError) fail(error.message);
      throw error;
    }
  case "request":
    try {
      process.exit(await reprint(rest));
    } catch (error) {
      if (error instanceof ReprintError) fail(error.message);
      throw error;
    }
  case "sessions":
    if (rest.length === 0) {
      process.stdout.write(listSessions());
      break;
    }
    if (rest[0] !== "delete" || rest.length !== 2 || rest[1]!.startsWith("-")) fail("usage: qm sessions delete <session>");
    try {
      const { id, trashedTo } = deleteSession(rest[1]!);
      console.log(`Moved session ${id} to ${trashedTo}.`);
    } catch (error) {
      if (error instanceof CannotDelete) fail(error.message);
      throw error;
    }
    break;
  case "memory": {
    if (rest.length !== 1 || rest[0] !== "reindex") fail("usage: qm memory reindex");
    const index = new MemoryIndex();
    const { notices, memories, handoffs } = index.rebuild(process.cwd());
    index.close();
    for (const notice of notices) console.error(`qm: ${notice}`);
    console.log(`Memory index rebuilt: ${memories} ${memories === 1 ? "memory" : "memories"} and ${handoffs} ${handoffs === 1 ? "Handoff" : "Handoffs"} for ${process.cwd()}.`);
    break;
  }
  case "changes":
    try {
      process.stdout.write(changesCommand(rest));
    } catch (error) {
      if (error instanceof RestoreError) fail(error.message);
      throw error;
    }
    break;
  case "restore":
    try {
      process.exit(await restoreCommand(rest, {
        out: (text) => process.stdout.write(text),
        // Asked whether or not stdin is a terminal, so a piped answer still shows what it answered.
        ask: async (question) => {
          process.stdout.write(question);
          for await (const line of console) return line;
          return undefined;
        },
      }));
    } catch (error) {
      if (error instanceof RestoreError) fail(error.message);
      throw error;
    }
  case "eval":
    try {
      process.exit(await evalCommand(rest, {
        say: (line) => console.error(line),
        // Asked whether or not stdin is a terminal, as qm restore asks.
        ask: async (question) => {
          process.stderr.write(question);
          for await (const line of console) return line;
          return undefined;
        },
      }));
    } catch (error) {
      if (error instanceof EvalUsageError) fail(error.message);
      throw error;
    }
  case "verify": {
    const input = new LineReader();
    const stop = new AbortController();
    process.on("SIGINT", () => stop.abort());
    try {
      process.exit(
        await verifyCommand(rest, {
          out: (text) => process.stdout.write(text),
          err: (text) => process.stderr.write(text),
          readAnswer: (signal) => input.next(signal),
          signal: stop.signal,
        }),
      );
    } catch (error) {
      if (error instanceof VerifyError) fail(error.message);
      throw error;
    }
  }
  case "worktrees":
    if (rest.length > 0) fail("usage: qm worktrees");
    process.stdout.write(await worktreesListing());
    break;
  case "cost":
    try {
      const chain = rest.includes("--chain");
      const tree = rest.includes("--tree");
      const [id, ...extra] = rest.filter((arg) => arg !== "--chain" && arg !== "--tree");
      if (!id || extra.length > 0 || id.startsWith("-") || (chain && tree)) fail("usage: qm cost <session> [--chain | --tree]");
      const { output, notes } = chain ? chainCostTable(id) : tree ? treeCostTable(id) : costTable(id);
      process.stdout.write(output);
      for (const note of notes) console.error(`qm: note: ${note}`);
    } catch (error) {
      if (error instanceof ReprintError) fail(error.message);
      throw error;
    }
    break;
  case undefined:
  case "help":
  case "--help":
    console.log(USAGE);
    break;
  default:
    fail(`unknown command "${command}".\n\n${USAGE}`);
}
process.exit(0);
