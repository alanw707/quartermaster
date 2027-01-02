import { openInBrowser } from "../browser.ts";
import { CODEX, CodexError, loginCodex, logoutCodex, parsePasted } from "../codex.ts";
import { COPILOT, CopilotError, loginCopilot, logoutCopilot } from "../copilot.ts";
import { getCredential, removeCredential, setCredential } from "../credentials.ts";
import { isApiKeyProvider, type ProviderName } from "../providers.ts";
import { ApiError } from "./router.ts";

/**
 * The app's logins (milestone four, ticket 11): the engine's own login flows
 * (`loginCopilot`, `loginCodex`, the stored API key), driven for the
 * Providers screen instead of a terminal. At most one flow per provider; a
 * new one cancels the one before.
 *
 * What a flow tells the page (`LoginView`) is only what the developer needs
 * to act on: the device code and the address to enter it at, the sign-in
 * address, and how it ended. Never a token, a key, the device code GitHub
 * polls with, or the PKCE verifier. A pasted API key goes into the store and
 * nowhere else: not into a view, an error, or a log line.
 */

/** How a provider is logged in to. */
export type LoginMethod = "key" | "device-code" | "browser";

export const LOGIN_METHODS: Record<ProviderName, LoginMethod> = {
  anthropic: "key",
  openrouter: "key", opencode: "key", "opencode-go": "key",
  copilot: "device-code",
  codex: "browser",
};

/** What the page shows while a flow waits. */
export type LoginShow =
  | { kind: "key" }
  | { kind: "device-code"; userCode: string; verificationUri: string }
  | {
      kind: "browser";
      /** The sign-in address to open. */
      url: string;
      /** Where the browser comes back to; the core listens there. */
      callback: string;
      /** False when the callback port was taken: only a pasted address can finish it. */
      listening: boolean;
      /** True when the core asked the developer's browser to open `url`. */
      opened: boolean;
    };

export type LoginState = "waiting" | "done" | "failed" | "cancelled";

export type LoginView = {
  provider: ProviderName;
  method: LoginMethod;
  state: LoginState;
  /** While `waiting`: what to show. */
  show?: LoginShow;
  /** When `failed`: why, in the engine's words. */
  error?: string;
  started: string;
  ended?: string;
};

class Flow {
  state: LoginState = "waiting";
  show?: LoginShow;
  error?: string;
  readonly started = new Date().toISOString();
  ended?: string;
  readonly abort = new AbortController();
  /** Settles when the flow has ended (its callback server closed, its polling stopped). */
  finished: Promise<void> = Promise.resolve();
  /** Pasted text waiting to be read, and a reader waiting for text. */
  private pastes: string[] = [];
  private reader?: (text: string | undefined) => void;

  constructor(readonly provider: ProviderName) {}

  view(): LoginView {
    return {
      provider: this.provider,
      method: LOGIN_METHODS[this.provider],
      state: this.state,
      ...(this.state === "waiting" && this.show ? { show: this.show } : {}),
      ...(this.error ? { error: this.error } : {}),
      started: this.started,
      ...(this.ended ? { ended: this.ended } : {}),
    };
  }

  end(state: Exclude<LoginState, "waiting">, error?: string): void {
    if (this.state !== "waiting") return;
    this.state = state;
    this.error = error;
    this.ended = new Date().toISOString();
  }

  /** Text pasted in the app, for `loginCodex`'s `pasted`. */
  paste(text: string): void {
    if (this.reader) {
      const reader = this.reader;
      this.reader = undefined;
      reader(text);
    } else {
      this.pastes.push(text);
    }
  }

  /** The next pasted text; undefined once `signal` aborts (the flow is over). */
  nextPaste(signal: AbortSignal): Promise<string | undefined> {
    const queued = this.pastes.shift();
    if (queued !== undefined) return Promise.resolve(queued);
    if (signal.aborted) return Promise.resolve(undefined);
    return new Promise((resolve) => {
      this.reader = resolve;
      signal.addEventListener(
        "abort",
        () => {
          if (this.reader === resolve) this.reader = undefined;
          resolve(undefined);
        },
        { once: true },
      );
    });
  }
}

/** A GitHub Enterprise domain as the page gives it: a host name, or an address naming one. */
function enterpriseHost(input: unknown): string | undefined {
  if (input === undefined || input === null || input === "") return undefined;
  if (typeof input !== "string") throw new ApiError(400, "enterprise must be a GitHub Enterprise domain");
  try {
    return new URL(input.includes("://") ? input : `https://${input}`).hostname;
  } catch {
    throw new ApiError(400, `"${input}" is not a GitHub Enterprise domain`);
  }
}

export class Logins {
  private flows = new Map<ProviderName, Flow>();

  /** The latest flow for a provider (waiting or ended), if one was started since the core began. */
  view(provider: ProviderName): LoginView | undefined {
    return this.flows.get(provider)?.view();
  }

  /** Whether the store holds a login for the provider. Nothing of the credential leaves here. */
  loggedIn(provider: ProviderName): boolean {
    const kind = getCredential(provider)?.kind;
    return provider === COPILOT ? kind === "copilot" : provider === CODEX ? kind === "codex" : kind === "api-key";
  }

  /** The non-secret facts of a stored login worth showing: Copilot's Enterprise domain. */
  details(provider: ProviderName): { enterpriseDomain?: string } {
    const credential = getCredential(provider);
    return credential?.kind === "copilot" && credential.enterpriseDomain ? { enterpriseDomain: credential.enterpriseDomain } : {};
  }

  /**
   * Start a login, cancelling a flow already waiting for this provider.
   * Resolves once there is something to show (or the flow has already failed).
   */
  async start(provider: ProviderName, options: { enterprise?: unknown } = {}): Promise<LoginView> {
    const enterpriseDomain = provider === COPILOT ? enterpriseHost(options.enterprise) : undefined;
    await this.cancel(provider);
    const flow = new Flow(provider);
    this.flows.set(provider, flow);

    if (isApiKeyProvider(provider)) {
      flow.show = { kind: "key" };
      return flow.view();
    }

    let shown!: () => void;
    const ready = new Promise<void>((resolve) => (shown = resolve));
    const signal = flow.abort.signal;
    const run =
      provider === COPILOT
        ? loginCopilot({
            enterpriseDomain,
            signal,
            show: ({ userCode, verificationUri }) => {
              flow.show = { kind: "device-code", userCode, verificationUri };
              shown();
            },
          })
        : loginCodex({
            signal,
            pasted: (stop) => flow.nextPaste(stop),
            show: ({ url, callback, listening }) => {
              flow.show = { kind: "browser", url, callback, listening, opened: openInBrowser(url) };
              shown();
            },
          });
    flow.finished = run.then(
      () => flow.end("done"),
      (error) => {
        if (signal.aborted) return flow.end("cancelled");
        if (error instanceof CopilotError || error instanceof CodexError) return flow.end("failed", error.message);
        console.error(`qm serve: the ${provider} login failed: ${(error as Error)?.stack ?? error}`);
        flow.end("failed", `the login failed: ${(error as Error)?.message ?? String(error)}`);
      },
    );
    await Promise.race([ready, flow.finished]);
    return flow.view();
  }

  /**
   * Text the developer pasted into a waiting flow: the Anthropic API key, or
   * the address the browser ended on (or the code) for Codex.
   */
  async paste(provider: ProviderName, text: unknown): Promise<LoginView> {
    const flow = this.flows.get(provider);
    if (!flow || flow.state !== "waiting") throw new ApiError(409, `no ${provider} login is waiting. Log in first.`);
    if (typeof text !== "string" || !text.trim()) throw new ApiError(400, isApiKeyProvider(provider) ? "no key given" : "nothing was pasted");
    if (isApiKeyProvider(provider)) {
      // The key goes into the store and nowhere else.
      setCredential(provider, { kind: "api-key", key: text.trim() });
      flow.end("done");
      return flow.view();
    }
    if (provider === CODEX) {
      // A code or an address never has a space in it: anything else is a slip, not a sign-in to try.
      if (/\s/.test(text.trim()) || !parsePasted(text).code) throw new ApiError(400, "that is not the address the browser ended on: it carries no code");
      flow.paste(text);
      // The code is swapped for tokens now; answer with how that went, if it is quick.
      await Promise.race([flow.finished, Bun.sleep(5_000)]);
      return flow.view();
    }
    throw new ApiError(400, `the ${provider} login takes nothing pasted: approve the code in the browser`);
  }

  /** Ask the developer's browser to open the waiting flow's own address again. */
  open(provider: ProviderName): LoginView {
    const flow = this.flows.get(provider);
    const show = flow?.state === "waiting" ? flow.show : undefined;
    if (!flow || !show || show.kind === "key") throw new ApiError(409, `no ${provider} login is waiting with an address to open`);
    const opened = openInBrowser(show.kind === "browser" ? show.url : show.verificationUri);
    if (show.kind === "browser") show.opened = show.opened || opened;
    return flow.view();
  }

  /** Stop a waiting flow; its callback server is closed before this resolves. */
  async cancel(provider: ProviderName): Promise<LoginView | undefined> {
    const flow = this.flows.get(provider);
    if (!flow) return undefined;
    if (flow.state === "waiting") {
      flow.abort.abort(new Error("cancelled"));
      flow.end("cancelled");
    }
    await flow.finished;
    return flow.view();
  }

  /** Remove the stored login, after stopping any flow waiting for it. False when there was none. */
  async logout(provider: ProviderName): Promise<boolean> {
    await this.cancel(provider);
    return provider === COPILOT ? logoutCopilot() : provider === CODEX ? logoutCodex() : removeCredential(provider);
  }

  /** Stop every waiting flow, as the core stops. */
  async cancelAll(): Promise<void> {
    await Promise.all([...this.flows.keys()].map((provider) => this.cancel(provider)));
  }
}
