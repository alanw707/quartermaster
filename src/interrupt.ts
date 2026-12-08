import { existsSync, rmSync } from "node:fs";

/**
 * Interrupts: how Ctrl+C reaches a session.
 *
 * In a terminal, Ctrl+C arrives as SIGINT (Bun maps the Windows console's
 * Ctrl+C event to it). Tests cannot send that on Windows: killing a child
 * with "SIGINT" terminates it outright. So, only when the environment variable
 * QM_TEST_INTERRUPT_FILE names a file, qm also watches for that file to
 * appear, deletes it, and calls the very same handler. Nothing else differs
 * between the two paths.
 */
export const TEST_INTERRUPT_FILE = "QM_TEST_INTERRUPT_FILE";

/** Call `handler` on every Ctrl+C. Returns a function that stops listening. */
export function onInterrupt(handler: () => void): () => void {
  process.on("SIGINT", handler);
  const file = process.env[TEST_INTERRUPT_FILE];
  let timer: ReturnType<typeof setInterval> | undefined;
  if (file) {
    timer = setInterval(() => {
      if (!existsSync(file)) return;
      // Handled before the file goes, so a test that sees it gone knows the handler has run.
      handler();
      rmSync(file, { force: true });
    }, 20);
    timer.unref();
  }
  return () => {
    process.off("SIGINT", handler);
    if (timer) clearInterval(timer);
  };
}

/** What a session did with an interrupt. */
export type InterruptOutcome =
  /** A turn was running and has been told to stop. */
  | "interrupted"
  /** The running turn had already been interrupted and has not stopped yet. */
  | "already"
  /** No turn was running. */
  | "idle";

/** Something that can be interrupted and ended: the session runner. */
export type Interruptible = {
  interrupt(): InterruptOutcome;
  end(reason: string): void;
};

/** How long a second Ctrl+C at the prompt has to follow the first to end the session. */
const DOUBLE_PRESS_MS = 2_000;

/**
 * Wire Ctrl+C to a session. During a turn it stops the turn and the session
 * carries on. If the turn does not stop and Ctrl+C is pressed again, the
 * session ends at once. At the prompt, Ctrl+C twice within two seconds ends
 * the session. Every way out is written to the record as `session_end`.
 */
export function handleInterrupts(session: Interruptible, say: (text: string) => void): () => void {
  let lastIdlePress = 0;
  return onInterrupt(() => {
    const outcome = session.interrupt();
    if (outcome === "interrupted") return;
    if (outcome === "already") {
      say("\nqm: the turn has not stopped; ending the session.\n");
      session.end("interrupted_twice");
      process.exit(130);
    }
    const now = Date.now();
    if (now - lastIdlePress < DOUBLE_PRESS_MS) {
      session.end("interrupt");
      process.exit(130);
    }
    lastIdlePress = now;
    say("\n(Press Ctrl+C again to end the session, or type /exit.)\n");
  });
}
