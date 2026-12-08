import { parseArgs } from "node:util";
import { COPILOT, CopilotError, formatCopilotModels, listCopilotModels, loginCopilot, logoutCopilot } from "./copilot.ts";
import { removeCredential } from "./credentials.ts";
import { API_KEY_PROVIDERS, isApiKeyProvider } from "./gateway.ts";

/** The command line's Copilot commands: login, logout and model listing. */

function fail(message: string): never {
  console.error(`qm: ${message}`);
  process.exit(1);
}

/** Copilot failures are expected (offline, not logged in); print them plainly. */
async function reporting<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof CopilotError) fail(error.message);
    throw error;
  }
}

function hostname(input: string): string {
  try {
    return new URL(input.includes("://") ? input : `https://${input}`).hostname;
  } catch {
    fail(`"${input}" is not a GitHub Enterprise domain`);
  }
}

/** `qm login copilot [--enterprise <domain>]` */
export async function copilotLogin(args: string[]): Promise<void> {
  const { values } = parseArgs({ args, options: { enterprise: { type: "string" } } });
  await reporting(() =>
    loginCopilot({
      enterpriseDomain: values.enterprise ? hostname(values.enterprise) : undefined,
      show: ({ userCode, verificationUri }) => {
        console.log(`Open ${verificationUri} and enter the code: ${userCode}`);
        console.log("Waiting for approval...");
      },
    }),
  );
  console.log("Logged in to Copilot.");
}

/** `qm logout <provider>` */
export function logout(args: string[]): void {
  const provider = args[0];
  const known = [COPILOT, ...API_KEY_PROVIDERS];
  if (!provider) fail(`name a provider: ${known.join(", ")}`);
  if (provider === COPILOT) {
    console.log(logoutCopilot() ? "Logged out of Copilot. The stored credentials are removed." : "Not logged in to Copilot.");
  } else if (isApiKeyProvider(provider)) {
    console.log(removeCredential(provider) ? `Removed the ${provider} API key.` : `No ${provider} API key is stored.`);
  } else {
    fail(`unknown provider "${provider}". Known: ${known.join(", ")}`);
  }
}

/** `qm models [copilot]` */
export async function models(args: string[]): Promise<void> {
  const provider = args[0] ?? COPILOT;
  if (provider !== COPILOT) fail(`only ${COPILOT} has a model listing. Run: qm models ${COPILOT}`);
  const listed = await reporting(listCopilotModels);
  if (listed.length === 0) fail("Copilot lists no chat models for this account");
  console.log("Copilot models for this account. Limits are in tokens, as Copilot reports them.\n");
  console.log(formatCopilotModels(listed));
}
