import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { credentialsPath } from "./paths.ts";

/**
 * The credential store: one local file, kept apart from every session record.
 * Nothing in here is ever passed to the session record module.
 */
export type Credential = { kind: "api-key"; key: string };

type Store = Record<string, Credential>;

function load(): Store {
  const path = credentialsPath();
  if (!existsSync(path)) return {};
  return JSON.parse(readFileSync(path, "utf8")) as Store;
}

export function getCredential(provider: string): Credential | undefined {
  return load()[provider];
}

export function setCredential(provider: string, credential: Credential): void {
  const path = credentialsPath();
  mkdirSync(dirname(path), { recursive: true });
  const store = load();
  store[provider] = credential;
  writeFileSync(path, JSON.stringify(store, null, 2) + "\n", { mode: 0o600 });
}
