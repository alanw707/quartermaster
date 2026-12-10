import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { sessionsDir } from "./paths.ts";
import { readEvents } from "./record.ts";
import { failedStatement, rebuildRequest, requestEvents, verifiedStatement } from "./requests.ts";
import { checkMessages, rebuildFailedStatement, rebuiltStatement } from "./rebuild-check.ts";

/** Thrown for mistakes in how the command was called; the CLI prints the message. */
export class ReprintError extends Error {}

/** The record file of a session, named by its id or by a prefix that fits only one session. */
export function findRecord(session: string): string {
  const dir = sessionsDir();
  const exact = join(dir, `${session}.jsonl`);
  if (existsSync(exact)) return exact;
  const matches = existsSync(dir)
    ? readdirSync(dir).filter((name) => name.endsWith(".jsonl") && name.startsWith(session))
    : [];
  if (matches.length === 0) throw new ReprintError(`no session "${session}" in ${dir}`);
  if (matches.length > 1) throw new ReprintError(`"${session}" fits ${matches.length} sessions; give more of the id`);
  return join(dir, matches[0]!);
}

/**
 * `qm request <session> <number>`: print one request a past session sent,
 * rebuilt from the session record alone. The body goes to stdout, byte for
 * byte; the verification statement goes to stderr, and beside it the
 * rebuild check's (ADR-0013): whether the request's messages follow from the
 * record's message events, one by one. Returns the exit code: 2 when the
 * hash does not verify (nothing is written to stdout); 3 when the bytes
 * verify but the record does not explain their messages (the bytes are
 * still printed: they are what was sent).
 */
export async function reprint(args: string[]): Promise<number> {
  const [session, number] = args;
  if (!session || !number) throw new ReprintError("usage: qm request <session> <number>");
  const index = Number(number);
  if (!Number.isInteger(index) || index < 1) throw new ReprintError(`"${number}" is not a request number; requests count from 1`);

  const path = findRecord(session);
  const events = readEvents(path);
  const sessionId = String(events[0]?.sessionId ?? session);
  const count = requestEvents(events).length;
  if (index > count) {
    throw new ReprintError(`session ${sessionId} sent ${count} request${count === 1 ? "" : "s"}; there is no request ${index}`);
  }

  const rebuilt = rebuildRequest(events, index);
  if (!rebuilt.ok) {
    console.error(`qm: ${failedStatement(index, sessionId, rebuilt.reason)}`);
    if (rebuilt.expected) console.error(`  hash of the bytes sent:   ${rebuilt.expected}`);
    if (rebuilt.actual) console.error(`  hash of the rebuilt bytes: ${rebuilt.actual}`);
    console.error(`  Nothing was printed, because the record cannot be trusted to show what was sent: ${path}`);
    return 2;
  }

  await Bun.write(Bun.stdout, rebuilt.bytes);
  if (process.stdout.isTTY) process.stdout.write("\n");
  console.error(verifiedStatement(index, count, sessionId, rebuilt.hash, rebuilt.bytes.length));
  // Beside the hash, the rebuild check (ADR-0013): the record's message events explain the messages sent.
  const checked = checkMessages(events, index);
  if (!checked.ok) {
    console.error(`qm: ${rebuildFailedStatement(index, sessionId, checked.reason)}`);
    console.error(`  The bytes above are what was sent, but the record's messages do not explain them: ${path}`);
    return 3;
  }
  console.error(rebuiltStatement(index, checked.messages.length));
  return 0;
}
