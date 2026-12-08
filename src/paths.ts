import { homedir } from "node:os";
import { join } from "node:path";

/** Everything Quartermaster keeps on this machine lives under one folder. */
export function qmHome(): string {
  return process.env.QM_HOME ?? join(homedir(), ".quartermaster");
}

export function credentialsPath(): string {
  return join(qmHome(), "credentials.json");
}

export function sessionsDir(): string {
  return join(qmHome(), "sessions");
}
