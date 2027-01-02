/**
 * The Providers screen's state: each provider's login state, and the login
 * flow it is in, kept from the core (`/api/providers…`, src/serve/providers-api.ts).
 * A waiting flow's progress is polled until it ends. No secret ever reaches
 * the page: the core answers with codes and addresses to show, never tokens,
 * and a pasted key is posted to the core and not kept here.
 */
import { invalidateCatalogue } from "./model-menu.ts";
import { signal } from "@preact/signals";
import { api, post } from "../api.ts";
import { messageOf } from "../format.ts";

export type LoginShow =
  | { kind: "key" }
  | { kind: "device-code"; userCode: string; verificationUri: string }
  | { kind: "browser"; url: string; callback: string; listening: boolean; opened: boolean };

export type LoginView = {
  provider: string;
  method: "key" | "device-code" | "browser";
  state: "waiting" | "done" | "failed" | "cancelled";
  show?: LoginShow;
  error?: string;
  started: string;
  ended?: string;
};

export type ProviderEntry = {
  name: string;
  /** The command line's way in, `qm login <name>`. */
  login: string;
  method: LoginView["method"];
  loggedIn: boolean;
  enterpriseDomain?: string;
  flow: LoginView | null;
};

const POLL_MS = 500;
const path = (name: string, rest = "") => `/api/providers/${encodeURIComponent(name)}${rest}`;

const TITLES: Record<string, string> = { openrouter: "OpenRouter", opencode: "OpenCode Zen", "opencode-go": "OpenCode Go", anthropic: "Anthropic", copilot: "GitHub Copilot", codex: "Codex (ChatGPT sign-in)" };
/** A provider as people know it; the settings and the command line keep its short name. */
export const providerTitle = (name: string): string => TITLES[name] ?? name;

export class ProvidersState {
  readonly entries = signal<ProviderEntry[]>([]);
  /** A problem per provider (a refused request), shown under it. */
  readonly problems = signal<Record<string, string | undefined>>({});
  private timer: ReturnType<typeof setInterval> | undefined;
  private polling = false;

  async load(): Promise<this> {
    await this.refresh();
    this.timer = setInterval(() => void this.poll(), POLL_MS);
    return this;
  }

  dispose(): void {
    clearInterval(this.timer);
  }

  async refresh(): Promise<void> {
    const { providers } = await api("/api/providers");
    this.entries.value = providers;
  }

  private setFlow(name: string, flow: LoginView): void {
    if (flow.state === "done") invalidateCatalogue();
    this.entries.value = this.entries.value.map((entry) => (entry.name === name ? { ...entry, flow } : entry));
  }

  private problem(name: string, message: string | undefined): void {
    this.problems.value = { ...this.problems.value, [name]: message };
  }

  /** Run a request for one provider; its failure goes on that provider's problem line. */
  private async act(name: string, work: () => Promise<unknown>): Promise<boolean> {
    this.problem(name, undefined);
    try {
      await work();
      return true;
    } catch (error) {
      this.problem(name, messageOf(error));
      return false;
    }
  }

  /** Follow every waiting flow but a key's (which waits on this page alone); a flow that ends reloads the list. */
  private async poll(): Promise<void> {
    if (this.polling) return;
    this.polling = true;
    try {
      let ended = false;
      for (const entry of this.entries.value) {
        if (entry.flow?.state !== "waiting" || entry.method === "key") continue;
        const flow: LoginView = await api(path(entry.name, "/login"));
        this.setFlow(entry.name, flow);
        if (flow.state !== "waiting") ended = true;
      }
      if (ended) await this.refresh();
    } catch {
      // The next poll tries again.
    } finally {
      this.polling = false;
    }
  }

  logIn(name: string, options: { enterprise?: string } = {}): Promise<boolean> {
    return this.act(name, async () => this.setFlow(name, await post(path(name, "/login"), options.enterprise ? { enterprise: options.enterprise } : {})));
  }

  /** The Anthropic key, or the address Codex's browser ended on. Sent to the core, and kept nowhere here. */
  paste(name: string, text: string): Promise<boolean> {
    return this.act(name, async () => {
      this.setFlow(name, await post(path(name, "/login/paste"), { text }));
      await this.refresh();
    });
  }

  openAgain(name: string): Promise<boolean> {
    return this.act(name, async () => this.setFlow(name, await post(path(name, "/login/open"), {})));
  }

  cancel(name: string): Promise<boolean> {
    return this.act(name, async () => this.setFlow(name, await post(path(name, "/login/cancel"), {})));
  }

  logOut(name: string): Promise<boolean> {
    return this.act(name, async () => {
      await post(path(name, "/logout"), {});
      invalidateCatalogue();
      await this.refresh();
    });
  }
}
