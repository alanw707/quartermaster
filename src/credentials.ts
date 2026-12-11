import { existsSync, readFileSync } from "node:fs";
import { patiently, replaceFile, withFileLock } from "./file-update.ts";
import { credentialsPath } from "./paths.ts";

/**
 * The credential store: one local file, kept apart from every session record.
 * Nothing in here is ever passed to the session record module.
 *
 * More than one process can write it at once: a login in the app (`qm serve`)
 * and one in a terminal (`qm login`), or a session renewing a token. So every
 * change is made under a lock file, re-reading the store inside it, and
 * written to a temporary file renamed over the store: a reader never sees half
 * a file, a change to one provider never loses another's, and of two changes
 * to the same provider the last one wins.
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
  return JSON.parse(patiently(() => readFileSync(path, "utf8"))) as Store;
}

/** Change the store under its lock, re-reading before each update. */
function update(change: (store: Store) => boolean): boolean {
  const path = credentialsPath();
  return withFileLock(path, () => {
    const store = load();
    if (!change(store)) return false;
    replaceFile(path, JSON.stringify(store, null, 2) + "\n");
    return true;
  });
}

export function getCredential(provider: string): Credential | undefined {
  return load()[provider];
}

export function setCredential(provider: string, credential: Credential): void {
  update((store) => {
    store[provider] = credential;
    return true;
  });
}

/** Remove one provider's credential. False when there was none to remove. */
export function removeCredential(provider: string): boolean {
  return update((store) => {
    if (!(provider in store)) return false;
    delete store[provider];
    return true;
  });
}
