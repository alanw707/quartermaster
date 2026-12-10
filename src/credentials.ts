import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { dirname } from "node:path";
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

/** Windows refuses a rename over, or a read of, a file another process has open for a moment. */
const BUSY = new Set(["EPERM", "EACCES", "EBUSY"]);

/** Run `work`, trying again for a short while while Windows says the file is busy. */
function patiently<T>(work: () => T): T {
  for (let attempt = 1; ; attempt++) {
    try {
      return work();
    } catch (error) {
      if (attempt >= 50 || !BUSY.has((error as NodeJS.ErrnoException).code ?? "")) throw error;
      Bun.sleepSync(10);
    }
  }
}

function load(): Store {
  const path = credentialsPath();
  if (!existsSync(path)) return {};
  return JSON.parse(patiently(() => readFileSync(path, "utf8"))) as Store;
}

/** A lock older than this was left by a process that died holding it. */
const STALE_LOCK_MS = 10_000;
const LOCK_WAIT_MS = 10_000;

/** Change the store under its lock: `change` edits the store as read inside the lock; true writes it back. */
function update(change: (store: Store) => boolean): boolean {
  const path = credentialsPath();
  mkdirSync(dirname(path), { recursive: true });
  const lock = `${path}.lock`;
  const deadline = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    try {
      closeSync(openSync(lock, "wx"));
      break;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? "";
      if (code !== "EEXIST" && !BUSY.has(code)) throw error;
      try {
        if (Date.now() - statSync(lock).mtimeMs > STALE_LOCK_MS) rmSync(lock, { force: true });
      } catch {
        // Gone already: try again.
      }
      if (Date.now() > deadline) throw new Error(`could not lock ${path}: ${lock} is held. If no qm is running, remove it.`);
      Bun.sleepSync(5 + Math.floor(Math.random() * 10));
    }
  }
  try {
    const store = load();
    if (!change(store)) return false;
    const temporary = `${path}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
    try {
      writeFileSync(temporary, JSON.stringify(store, null, 2) + "\n", { mode: 0o600 });
      patiently(() => renameSync(temporary, path));
    } finally {
      rmSync(temporary, { force: true });
    }
    return true;
  } finally {
    rmSync(lock, { force: true });
  }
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
