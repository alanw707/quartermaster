#!/usr/bin/env bun
import { parseArgs } from "node:util";
import { API_KEY_PROVIDERS, PROVIDERS } from "./providers.ts";
import license from "../LICENSE" with { type: "text" };
import { versionLine } from "./version.ts";
import { fail } from "./cli-fail.ts";

// Every command's module is imported when that command runs (the table below), so
// `qm --version` and `qm --help` load only this file, the version and the usage text.

const USAGE = `qm, the Quartermaster command line

  qm login <provider>                      store an API key (${API_KEY_PROVIDERS.join(", ")})
  qm login copilot                         log in to Copilot with a device code
  qm login codex                           sign in with ChatGPT in the browser, for OpenAI's Codex models
  qm logout <provider>                     remove stored credentials (copilot, codex, ${API_KEY_PROVIDERS.join(", ")})
  qm agents [--days <n> | --all] [--json]  worker outcomes and usage from local records (default: 30 days)
  qm models [copilot | codex]              list a provider's models and their context limits (default copilot)
  qm run --provider <name> --model <id>    start a session in the current folder (${PROVIDERS.join(", ")});
                                           either flag may be left out when config.json sets "provider" and "model"
      --bot <name>                        opt into quartermaster, lookout, caretaker or scribe
      --permissions <level>                ask: ask before every write, edit and command;
                                           allow-edits: writes and edits go ahead, commands still ask;
                                           yolo (default): everything goes ahead, nothing is asked
                                           At a prompt, [a]lways saves a rule in .quartermaster/permissions.json;
                                           rules in QM_HOME's permissions.json apply everywhere
      --goal <objective>                   pursue the objective as a goal first: rounds of work, the project checks
                                           and a model review, then the prompt; --goal-tokens <n> sets its token budget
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
  qm sessions [--limit <n>]                list past sessions, newest first, with their cost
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
  qm worktrees [--json]                    list the worktrees sessions were started in (QM_HOME's worktrees folder):
                                           branch, repository, session, and the commits and files left in each; --json prints an array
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
  qm sandbox                               list the folders opened to sandboxed commands
  qm sandbox close <folder> | --all        close one, or all, to them again; its files stay as they are
  qm memory reindex                        rebuild the memory index (QM_HOME's index.db) from the memory files and
                                           session records, for the current folder's project
`;

/** A command of `qm`: its module, loaded when it runs. One that ends the process itself does not return. */
type Command = (args: string[]) => unknown;

const COMMANDS = new Map<string, Command>([
  ["login", async (args) => (await import("./cli-setup.ts")).login(args)],
  ["logout", async (args) => (await import("./copilot-commands.ts")).logout(args)],
  ["agents", async (args) => (await import("./agents/metrics.ts")).agentsCommand(args)],
  ["models", async (args) => (await import("./copilot-commands.ts")).models(args)],
  ["run", async (args) => (await import("./cli-run.ts")).run(args)],
  ["config", async (args) => (await import("./cli-setup.ts")).config(args)],
  [
    "serve",
    async (args) => {
      const { values } = parseArgs({ args, options: { port: { type: "string" } } });
      const port = values.port === undefined ? 0 : Number(values.port);
      if (!(Number.isInteger(port) && port >= 0 && port < 65536)) fail("--port takes a port number");
      const { serve } = await import("./serve/server.ts");
      await serve({ port });
    },
  ],
  ["update", async (args) => process.exit(await (await import("./update-cli.ts")).updateCommand(args))],
  [
    "sandbox",
    async (args) => {
      const { closeFolder, openedFolders, SandboxError } = await import("./sandbox.ts");
      const [action, target] = args;
      if (action === undefined) {
        const opened = openedFolders();
        return console.log(opened.length ? opened.map((each) => each.folder).join("\n") : "No folder is open to sandboxed commands.");
      }
      if (action !== "close" || !target || args.length > 2) fail("usage: qm sandbox [close <folder> | close --all]");
      try {
        const folders = target === "--all" ? openedFolders().map((each) => each.folder) : [target];
        for (const folder of folders) {
          if (!(await closeFolder(folder))) fail(`${folder} is not open to sandboxed commands`);
          console.log(`Closed ${folder}`);
        }
      } catch (error) {
        if (error instanceof SandboxError) fail(error.message);
        throw error;
      }
    },
  ],
  ["license", () => console.log(license.trim())],
  ["version", () => console.log(versionLine())],
  ["--version", () => console.log(versionLine())],
  [
    "replay",
    async (args) => {
      const [{ replayCommand }, { ReprintError }] = await Promise.all([import("./context/replay-command.ts"), import("./reprint.ts")]);
      try {
        process.exit(await replayCommand(args));
      } catch (error) {
        if (error instanceof ReprintError) fail(error.message);
        throw error;
      }
    },
  ],
  [
    "request",
    async (args) => {
      const { reprint, ReprintError } = await import("./reprint.ts");
      try {
        process.exit(await reprint(args));
      } catch (error) {
        if (error instanceof ReprintError) fail(error.message);
        throw error;
      }
    },
  ],
  [
    "sessions",
    async (args) => {
      if (args[0] !== "delete") {
        let limit: number | undefined;
        if (args.length > 0) {
          const raw = args[1] ?? "";
          limit = Number(raw);
          if (args.length !== 2 || args[0] !== "--limit" || !/^\d+$/.test(raw) || !Number.isSafeInteger(limit) || limit < 1)
            fail("usage: qm sessions [--limit <n>] (n must be a positive integer)");
        }
        process.stdout.write((await import("./sessions.ts")).listSessions(limit));
        return;
      }
      if (args.length !== 2 || args[1]!.startsWith("-")) fail("usage: qm sessions delete <session>");
      const { CannotDelete, deleteSession } = await import("./delete.ts");
      try {
        const { id, trashedTo } = deleteSession(args[1]!);
        console.log(`Moved session ${id} to ${trashedTo}.`);
      } catch (error) {
        if (error instanceof CannotDelete) fail(error.message);
        throw error;
      }
    },
  ],
  [
    "memory",
    async (args) => {
      if (args.length !== 1 || args[0] !== "reindex") fail("usage: qm memory reindex");
      const { MemoryIndex } = await import("./memory/index.ts");
      const index = new MemoryIndex();
      const { notices, memories, handoffs } = index.rebuild(process.cwd());
      index.close();
      for (const notice of notices) console.error(`qm: ${notice}`);
      console.log(`Memory index rebuilt: ${memories} ${memories === 1 ? "memory" : "memories"} and ${handoffs} ${handoffs === 1 ? "Handoff" : "Handoffs"} for ${process.cwd()}.`);
    },
  ],
  [
    "changes",
    async (args) => {
      const { changesCommand, RestoreError } = await import("./restore-cli.ts");
      try {
        process.stdout.write(changesCommand(args));
      } catch (error) {
        if (error instanceof RestoreError) fail(error.message);
        throw error;
      }
    },
  ],
  [
    "restore",
    async (args) => {
      const { restoreCommand, RestoreError } = await import("./restore-cli.ts");
      try {
        process.exit(await restoreCommand(args, {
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
    },
  ],
  [
    "eval",
    async (args) => {
      const { evalCommand, EvalUsageError } = await import("./eval/cli.ts");
      try {
        process.exit(await evalCommand(args, {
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
    },
  ],
  [
    "verify",
    async (args) => {
      const [{ LineReader }, { verifyCommand, VerifyError }] = await Promise.all([import("./input.ts"), import("./verify-cli.ts")]);
      const input = new LineReader();
      const stop = new AbortController();
      process.on("SIGINT", () => stop.abort());
      try {
        process.exit(
          await verifyCommand(args, {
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
    },
  ],
  [
    "worktrees",
    async (args) => {
      if (args.some((arg) => arg !== "--json") || args.filter((arg) => arg === "--json").length > 1) fail("usage: qm worktrees [--json]");
      process.stdout.write(await (await import("./worktrees-cli.ts")).worktreesListing(args.includes("--json")));
    },
  ],
  [
    "cost",
    async (args) => {
      const { ReprintError } = await import("./reprint.ts");
      try {
        const chain = args.includes("--chain");
        const tree = args.includes("--tree");
        const [id, ...extra] = args.filter((arg) => arg !== "--chain" && arg !== "--tree");
        if (!id || extra.length > 0 || id.startsWith("-") || (chain && tree)) fail("usage: qm cost <session> [--chain | --tree]");
        const { output, notes } = chain
          ? (await import("./chain.ts")).chainCostTable(id)
          : tree
            ? (await import("./workers/tree-cost.ts")).treeCostTable(id)
            : (await import("./sessions.ts")).costTable(id);
        process.stdout.write(output);
        for (const note of notes) console.error(`qm: note: ${note}`);
      } catch (error) {
        if (error instanceof ReprintError) fail(error.message);
        throw error;
      }
    },
  ],
  ["help", () => console.log(USAGE)],
  ["--help", () => console.log(USAGE)],
]);

const [command, ...rest] = process.argv.slice(2);
// Not a command for people: qm starting its shells in a process of their own (shell-host.ts).
if (command === "__shell-host") {
  (await import("./shell-host.ts")).runShellHost(rest[0] === "sandboxed");
  // It serves until qm lets go of it.
  await new Promise(() => {});
}
if (command === undefined) console.log(USAGE);
else {
  const chosen = COMMANDS.get(command);
  if (!chosen) fail(`unknown command "${command}".\n\n${USAGE}`);
  // `qm <command> --help` is the usage, as `qm --help` is: no command reads either flag itself.
  if (rest.includes("--help") || rest.includes("-h")) {
    console.log(USAGE);
    process.exit(0);
  }
  try {
    await chosen(rest);
  } catch (error) {
    // A flag the command does not take, or a missing value: said in one line, never as a stack trace.
    const code = (error as { code?: unknown } | undefined)?.code;
    if (typeof code === "string" && code.startsWith("ERR_PARSE_ARGS")) fail(`${(error as Error).message}. See qm --help.`);
    throw error;
  }
}
process.exit(0);
