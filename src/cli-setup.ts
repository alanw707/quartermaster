import { existsSync } from "node:fs";
import { codexLogin } from "./codex-commands.ts";
import { copilotLogin } from "./copilot-commands.ts";
import { setCredential } from "./credentials.ts";
import { API_KEY_PROVIDERS, isApiKeyProvider } from "./providers.ts";
import { ConfigError, loadSettings, SETTING_KEYS } from "./settings.ts";
import { fail } from "./cli-fail.ts";

/** `qm login` and `qm config`, loaded only when one of them runs (`cli.ts`). */

async function readLine(prompt: string): Promise<string | undefined> {
  if (process.stdin.isTTY) process.stdout.write(prompt);
  for await (const line of console) return line;
  return undefined;
}

export async function login(args: string[]) {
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

/**
 * `qm config`: the settings a session started in the current folder would
 * get, each with its value and source, then the files read and any unknown
 * keys (kept, with no effect).
 */
export function config(args: string[]) {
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
