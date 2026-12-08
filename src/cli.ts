#!/usr/bin/env bun
import { parseArgs } from "node:util";
import { setCredential } from "./credentials.ts";
import { apiKeyFor, isProvider, PROVIDERS } from "./gateway.ts";
import { reprint, ReprintError } from "./reprint.ts";
import { Session } from "./runner.ts";

const USAGE = `qm, the Quartermaster command line

  qm login <provider>                      store an API key (${PROVIDERS.join(", ")})
  qm run --provider <name> --model <id>    start a session in the current folder
  qm request <session> <number>            print a request a past session sent, verified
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
  const provider = requireProvider(args[0]);
  const key = (await readLine(`API key for ${provider}: `))?.trim();
  if (!key) fail("no key given");
  setCredential(provider, { kind: "api-key", key });
  console.log(`Stored the ${provider} API key.`);
}

async function run(args: string[]) {
  const { values } = parseArgs({
    args,
    options: { provider: { type: "string" }, model: { type: "string" } },
  });
  const provider = requireProvider(values.provider);
  if (!values.model) fail("name a model with --model");
  if (!apiKeyFor(provider)) fail(`no credentials for ${provider}. Run: qm login ${provider}`);

  const session = new Session({
    provider,
    modelId: values.model,
    cwd: process.cwd(),
    write: (text) => process.stdout.write(text),
  });
  console.error(`Session ${session.record.sessionId} (${provider}, ${values.model}) in ${process.cwd()}`);
  console.error(`Record: ${session.record.path}`);

  if (process.stdin.isTTY) process.stdout.write("> ");
  for await (const line of console) {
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
  case "run":
    await run(rest);
    break;
  case "request":
    try {
      process.exit(await reprint(rest));
    } catch (error) {
      if (error instanceof ReprintError) fail(error.message);
      throw error;
    }
  case undefined:
  case "help":
  case "--help":
    console.log(USAGE);
    break;
  default:
    fail(`unknown command "${command}".\n\n${USAGE}`);
}
process.exit(0);
