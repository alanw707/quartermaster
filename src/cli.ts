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
  const session = new Session({
    connection,
    cwd: process.cwd(),
    onEvent: (event) => printEvent(event, (text) => process.stdout.write(text), (text) => process.stderr.write(text)),
    toolOutputCap,
    permissionLevel,
    readAnswer: (signal) => input.next(signal),
  });
  const interrupts = handleInterrupts(session, (text) => process.stderr.write(text));
  console.error(`Session ${session.record.sessionId} (${provider}, ${values.model}) in ${process.cwd()}`);
  console.error(`Record: ${session.record.path}`);

  if (process.stdin.isTTY) process.stdout.write("> ");
  for (let line = await input.next(); line !== undefined; line = await input.next()) {
    interrupts.lineEntered();
    const text = line.trim();
    if (text === "/exit") break;
    if (text) await session.turn(text);
    if (process.stdin.isTTY) process.stdout.write("> ");
  }
  session.end("user_exit");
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
