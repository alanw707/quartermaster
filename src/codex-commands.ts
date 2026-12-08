import { CodexError, formatCodexModels, listCodexModels, loginCodex } from "./codex.ts";
import { LineReader } from "./input.ts";

/** The command line's Codex commands: login and the model table. */

function fail(message: string): never {
  console.error(`qm: ${message}`);
  process.exit(1);
}

/**
 * Open the sign-in address in the developer's browser, only when someone is
 * at the terminal (never under tests, whose output is piped) and
 * QM_NO_BROWSER is not set. The address is printed either way.
 */
function openBrowser(url: string): void {
  if (!process.stdout.isTTY || process.env.QM_NO_BROWSER) return;
  const command =
    process.platform === "win32"
      ? ["rundll32", "url.dll,FileProtocolHandler", url]
      : process.platform === "darwin"
        ? ["open", url]
        : ["xdg-open", url];
  try {
    Bun.spawn(command, { stdin: "ignore", stdout: "ignore", stderr: "ignore" });
  } catch {
    // No browser to open; the printed address is enough.
  }
}

/** `qm login codex` */
export async function codexLogin(args: string[]): Promise<void> {
  if (args.length > 0) fail(`qm login codex takes no options`);
  const input = new LineReader();
  try {
    await loginCodex({
      show: ({ url, callback, listening }) => {
        console.log("Sign in with your ChatGPT account at this address:\n");
        console.log(`${url}\n`);
        console.log(
          listening
            ? `Waiting for the browser to come back to ${callback}.`
            : `Port ${new URL(callback).port} is in use, so the browser cannot hand the sign-in back to qm by itself.`,
        );
        console.log("If the browser cannot reach it, paste the address the browser ended on (or the code) here and press Enter.");
        openBrowser(url);
      },
      pasted: (signal) => input.next(signal),
    });
  } catch (error) {
    if (error instanceof CodexError) fail(error.message);
    throw error;
  }
  console.log("Logged in to Codex.");
  console.log("Note: qm signs in as the Codex command line does and is not an approved OpenAI partner (ADR-0007); OpenAI may stop this at any time.");
}

/** `qm models codex` */
export function codexModels(): void {
  console.log("Codex models, from Pi's model table (the Codex backend has no listing to read). Limits are in tokens.\n");
  console.log(formatCodexModels(listCodexModels()));
}
