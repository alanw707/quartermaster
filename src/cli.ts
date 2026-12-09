#!/usr/bin/env bun
import { parseArgs } from "node:util";
import { printEvent } from "./cli-output.ts";
import { codexLogin } from "./codex-commands.ts";
import { copilotLogin, logout, models } from "./copilot-commands.ts";
import { setCredential } from "./credentials.ts";
import { API_KEY_PROVIDERS, connect, GatewayError, isApiKeyProvider, isProvider, PROVIDERS } from "./gateway.ts";
import { reprint, ReprintError } from "./reprint.ts";
import { LineReader } from "./input.ts";
import { handleInterrupts } from "./interrupt.ts";
import { DEFAULT_PERMISSION_LEVEL, isPermissionLevel, PERMISSION_LEVELS } from "./permissions.ts";
import { Session } from "./runner.ts";
import { buildHandoffByRules, requestHandoff, startFromHandoff, type HandoffRequest } from "./handoff.ts";
import type { RunnerEvent } from "./events.ts";
import { serve } from "./serve/server.ts";
import { costTable, listSessions } from "./sessions.ts";
import { versionLine } from "./version.ts";

const USAGE = `qm, the Quartermaster command line

  qm login <provider>                      store an API key (${API_KEY_PROVIDERS.join(", ")})
  qm login copilot                         log in to Copilot with a device code
  qm login codex                           sign in with ChatGPT in the browser, for OpenAI's Codex models
  qm logout <provider>                     remove stored credentials (copilot, codex, ${API_KEY_PROVIDERS.join(", ")})
  qm models [copilot | codex]              list a provider's models and their context limits (default copilot)
  qm run --provider <name> --model <id>    start a session in the current folder (${PROVIDERS.join(", ")})
      --permissions <level>                ask (default): ask before every write, edit and command;
                                           allow-edits: writes and edits go ahead, commands still ask
  qm --version                             print the version and the commit it was built from
  qm request <session> <number>            print a request a past session sent, verified
  qm sessions                              list past sessions, newest first, with their cost
  qm cost <session>                        print a past session's tokens and cost, turn by turn
  qm serve [--port <n>]                    run the core for the desktop app on 127.0.0.1 until stdin closes
`;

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
    options: { provider: { type: "string" }, model: { type: "string" }, "tool-output-cap": { type: "string" }, permissions: { type: "string" } },
  });
  const permissionLevel = values.permissions ?? DEFAULT_PERMISSION_LEVEL;
  if (!isPermissionLevel(permissionLevel)) fail(`unknown permission level "${permissionLevel}". Known: ${PERMISSION_LEVELS.join(", ")}`);
  const capText = values["tool-output-cap"];
  const toolOutputCap = capText === undefined ? undefined : Number(capText);
  if (toolOutputCap !== undefined && !(Number.isInteger(toolOutputCap) && toolOutputCap > 0)) {
    fail("--tool-output-cap takes a whole number of characters above zero");
  }
  const provider = requireProvider(values.provider);
  if (!values.model) fail("name a model with --model");
  let connection;
  try {
    connection = await connect(provider, values.model);
  } catch (error) {
    if (error instanceof GatewayError) fail(error.message);
    throw error;
  }

  // One reader for turns and permission answers, so neither takes the other's line.
  const input = new LineReader();
  const say = (text: string) => process.stderr.write(text);
  const onEvent = (event: RunnerEvent) => printEvent(event, (text) => process.stdout.write(text), say);
  const readAnswer = (signal?: AbortSignal) => input.next(signal);
  let session = new Session({ connection, cwd: process.cwd(), onEvent, toolOutputCap, permissionLevel, readAnswer });
  let interrupts = handleInterrupts(session, say);
  const announce = (provider: string, model: string) => {
    console.error(`Session ${session.record.sessionId} (${provider}, ${model}) in ${process.cwd()}`);
    console.error(`Record: ${session.record.path}`);
  };
  announce(provider, values.model);

  if (process.stdin.isTTY) process.stdout.write("> ");
  for (let line = await input.next(); line !== undefined; line = await input.next()) {
    interrupts.lineEntered();
    const text = line.trim();
    if (text === "/exit") break;
    if (text === "/handoff") {
      let request = await requestHandoff(session);
      // Any failure but the context limit (which the core answers with the rules), or a reply
      // with no text: the developer chooses.
      let rulesChosen = false;
      while (!request.ok && request.reason !== "interrupted") {
        const choice = await chooseAfterFailure(input);
        if (choice === "retry") request = await requestHandoff(session);
        else if (choice === "rules") {
          rulesChosen = true;
          request = { ok: true, handoff: buildHandoffByRules(session) };
        } else break;
      }
      if (!request.ok) {
        console.error(`qm: no Handoff was drafted (${NO_HANDOFF[request.reason]}); the session carries on.`);
      } else {
        const { handoff } = request;
        const ruleBuilt = handoff.drafted === "rules";
        // The session has ended: Ctrl+C from here on is the default, which quits.
        interrupts.stop();
        // The Handoff as recorded: what the new session will be sent, whatever streamed before it.
        process.stdout.write(`\n--- Handoff${ruleBuilt ? " (rule-built)" : ""} ---\n${handoff.text}\n---\n`);
        console.error(
          ruleBuilt
            ? `qm: Handoff built by fixed rules from the record${rulesChosen ? "" : " (the drafting request failed at the context limit)"}; ` +
                `Decisions made, Next steps and Open questions are left empty. Session ${handoff.sessionId} ended.`
            : `qm: Handoff drafted; session ${handoff.sessionId} ended.`,
        );
        if (!(await chooseStart(input))) return;
        let started;
        try {
          started = await startFromHandoff(handoff, { onEvent, readAnswer });
        } catch (error) {
          if (error instanceof GatewayError) fail(error.message);
          throw error;
        }
        session = started.session;
        interrupts = handleInterrupts(session, say);
        announce(handoff.provider, handoff.model);
        console.error(`Started from the Handoff of session ${handoff.sessionId}.`);
        await started.firstTurn;
      }
    } else if (text) {
      await session.turn(text);
    }
    if (process.stdin.isTTY) process.stdout.write("> ");
  }
  session.end("user_exit");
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

/** After a Handoff: `[s]tart · [q]uit`. True to start; quit, or input ending, is false. */
async function chooseStart(input: LineReader): Promise<boolean> {
  while (true) {
    process.stdout.write("\n[s]tart · [q]uit ");
    const answer = (await input.next())?.trim().toLowerCase();
    if (answer === undefined || answer === "q" || answer === "quit") return false;
    if (answer === "s" || answer === "start") return true;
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
  case "serve": {
    const { values } = parseArgs({ args: rest, options: { port: { type: "string" } } });
    const port = values.port === undefined ? 0 : Number(values.port);
    if (!(Number.isInteger(port) && port >= 0 && port < 65536)) fail("--port takes a port number");
    await serve({ port });
    break;
  }
  case "version":
  case "--version":
    console.log(versionLine());
    break;
  case "request":
    try {
      process.exit(await reprint(rest));
    } catch (error) {
      if (error instanceof ReprintError) fail(error.message);
      throw error;
    }
  case "sessions":
    process.stdout.write(listSessions());
    break;
  case "cost":
    try {
      if (!rest[0]) fail("usage: qm cost <session>");
      const { output, notes } = costTable(rest[0]);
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
