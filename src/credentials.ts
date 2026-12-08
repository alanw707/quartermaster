import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { credentialsPath } from "./paths.ts";

/**
 * The credential store: one local file, kept apart from every session record.
 * Nothing in here is ever passed to the session record module.
 */
export type Credential =
  | { kind: "api-key"; key: string }
  | {
      kind: "copilot";
      /** Long-lived GitHub login from the device flow; renews the Copilot token. */
      githubToken: string;
      /** Short-lived token the Copilot API accepts. */
      copilotToken: string;
      /** When the Copilot token stops working, in milliseconds since the epoch. */
      copilotTokenExpiresAt: number;
      /** The Copilot API address for this account. */
      apiBaseUrl: string;
      enterpriseDomain?: string;
    }
  | {
      kind: "codex";
      /** Short-lived OAuth access token from the ChatGPT sign-in (a JWT). */
      accessToken: string;
      /** Renews the access token; OpenAI may hand out a new one with each renewal. */
      refreshToken: string;
      /** When the access token stops working, in milliseconds since the epoch. */
      expiresAt: number;
      /** The ChatGPT account the token is for, read from the token itself. */
      accountId: string;
    };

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

/** Remove one provider's credential. False when there was none to remove. */
export function removeCredential(provider: string): boolean {
  const store = load();
  if (!(provider in store)) return false;
  delete store[provider];
  writeFileSync(credentialsPath(), JSON.stringify(store, null, 2) + "\n", { mode: 0o600 });
  return true;
}
