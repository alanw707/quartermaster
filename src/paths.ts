import { homedir } from "node:os";
import { join } from "node:path";

/** Everything Quartermaster keeps on this machine lives under one folder. */
export function qmHome(): string {
  return process.env.QM_HOME ?? join(homedir(), ".quartermaster");
}

/** Copilot's user configuration root; an environment override keeps tests isolated. */
export function copilotHome(): string {
  return process.env.QM_COPILOT_HOME ?? join(homedir(), ".copilot");
}

/** Pi's user configuration root; an environment override keeps tests isolated. */
export function piHome(): string {
  return process.env.QM_PI_HOME ?? join(homedir(), ".pi");
}

/**
 * The user's `~/.agents/` folder, which other agents share (skills written
 * for them live in its `skills/`). `QM_AGENTS_HOME` replaces it, as
 * `QM_HOME` replaces Quartermaster's own, so a test never reads the real one.
 */
export function agentsHome(): string {
  return process.env.QM_AGENTS_HOME ?? join(homedir(), ".agents");
}

export function credentialsPath(): string {
  return join(qmHome(), "credentials.json");
}

export function sessionsDir(): string {
  return join(qmHome(), "sessions");
}

/**
 * Where a deleted session's record goes (delete.ts): `<home>/trash/sessions/`.
 * Nothing in Quartermaster reads it; emptying it removes the records for good.
 */
export function sessionsTrashDir(): string {
  return join(qmHome(), "trash", "sessions");
}

/** The checkpoint store (milestone eight, ADR-0021): `<home>/checkpoints/<project id>/blobs/`. */
export function checkpointsDir(): string {
  return join(qmHome(), "checkpoints");
}
