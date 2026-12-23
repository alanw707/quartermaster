/**
 * The Providers screen (story 43): each provider's login state, with login
 * and logout, so that no terminal is needed.
 * - Anthropic takes a pasted key, which goes to the core and is not shown again.
 * - Copilot shows the device code and the address to enter it at, then waits.
 * - Codex opens the browser and the core takes the browser's return; the
 *   address the browser ended on can be pasted instead.
 */
import { go, route } from "../state/route.ts";
import { useSignal } from "@preact/signals";
import { useEffect } from "preact/hooks";
import { Field, useLoad } from "../components/common.tsx";
import { providerTitle, ProvidersState, type LoginView, type ProviderEntry } from "../state/providers.ts";

export function ProvidersView({ provider }: { provider?: string }) {
  const current = route.value.route;
  const back = current.view === "providers" ? current.returnTo : undefined;
  const state = useLoad(() => new ProvidersState().load());
  useEffect(() => () => state?.dispose(), [state]);
  useEffect(() => {
    if (state && provider) document.querySelector(`[data-provider="${CSS.escape(provider)}"]`)?.scrollIntoView({ block: "nearest" });
  }, [state, provider]);
  if (!state) return null;
  return (
    <>
      <h2>Providers</h2>
      {(back || (provider && state.entries.value.some(p => p.name === provider && p.loggedIn))) && <button type="button" class={state.entries.value.some(p => p.loggedIn) ? "primary" : undefined} onClick={() => go(back ?? {view: "new"})}>{state.entries.value.some(p => p.loggedIn) ? "Continue to new session" : "Back to new session"}</button>}
      <p class="facts">Logins are kept in this machine's credentials file, shared with the qm command line.</p>
      <div id="providers">
        {state.entries.value.map((entry) => (
          <ProviderPanel state={state} entry={entry} focused={entry.name === provider} />
        ))}
      </div>
    </>
  );
}

function ProviderPanel({ state, entry, focused }: { state: ProvidersState; entry: ProviderEntry; focused: boolean }) {
  const enterprise = useSignal("");
  /** Whether the GitHub Enterprise field is shown: most people never need it. */
  const usingEnterprise = useSignal(false);
  /** Whether Log out was pressed and waits for its Yes. */
  const confirmingLogOut = useSignal(false);
  const flow = entry.flow;
  const waiting = flow?.state === "waiting";
  const problem = state.problems.value[entry.name];
  const name = entry.name;
  return (
    <section class={`provider${focused ? " focused" : ""}`} data-provider={name} aria-labelledby={`login-${name}`}>
      <h3 id={`login-${name}`}>{providerTitle(name)}</h3>
      <p role="status" class={`login-state ${entry.loggedIn ? "in" : "out"}`}>
        {entry.loggedIn ? "Logged in" : "Not logged in"}
        {entry.enterpriseDomain && ` (GitHub Enterprise: ${entry.enterpriseDomain})`}
      </p>
      {!waiting && (
        <div class="login-actions">
          {name === "copilot" && !entry.loggedIn && usingEnterprise.value && (
            <Field label="GitHub Enterprise domain">
              <input value={enterprise.value} placeholder="company.ghe.com" onInput={(e) => (enterprise.value = e.currentTarget.value)} />
            </Field>
          )}
          {/* Log in is the next step for a provider not logged into, so it is primary there. */}
          <button type="button" class={entry.loggedIn ? undefined : "primary"} onClick={() => void state.logIn(name, { enterprise: (usingEnterprise.value && enterprise.value.trim()) || undefined })}>
            {entry.loggedIn ? "Log in again" : "Log in"}
          </button>{" "}
          {name === "copilot" && !entry.loggedIn && !usingEnterprise.value && (
            <button type="button" class="link-button" onClick={() => (usingEnterprise.value = true)}>
              Using GitHub Enterprise?
            </button>
          )}
          {entry.loggedIn &&
            (confirmingLogOut.value ? (
              <span onKeyDown={event => { if (event.key === "Escape") { event.stopPropagation(); confirmingLogOut.value = false; } }} class="log-out-confirm" role="group" aria-label={`Log out of ${providerTitle(name)}?`}>
                {`Log out of ${providerTitle(name)}?`}{" "}
                <button
                  type="button"
                  class="danger"
                  onClick={() => {
                    confirmingLogOut.value = false;
                    void state.logOut(name);
                  }}
                >
                  Yes
                </button>{" "}
                <button type="button" onClick={() => (confirmingLogOut.value = false)}>
                  No
                </button>
              </span>
            ) : (
              <button type="button" class="danger" onClick={() => (confirmingLogOut.value = true)}>
                Log out
              </button>
            ))}
        </div>
      )}
      {flow && <FlowPanel state={state} entry={entry} flow={flow} />}
      {problem && (
        <p class="error" role="alert">
          {problem}
        </p>
      )}
      <details class="provider-terminal">
        <summary>Terminal sign-in</summary>
        <code>{entry.login}</code>
      </details>
    </section>
  );
}

function FlowPanel({ state, entry, flow }: { state: ProvidersState; entry: ProviderEntry; flow: LoginView }) {
  const name = entry.name;
  if (flow.state === "done") return entry.loggedIn ? <p class="login-done">Logged in to {providerTitle(name)}.</p> : null;
  if (flow.state === "cancelled") return <p class="muted login-cancelled">The login was cancelled.</p>;
  if (flow.state === "failed")
    return (
      <p class="error login-failed" role="alert">
        The login failed: {flow.error}
      </p>
    );
  const show = flow.show;
  const cancel = (
    <button type="button" onClick={() => void state.cancel(name)}>
      Cancel
    </button>
  );
  if (!show || show.kind === "key") return <KeyForm state={state} name={name} cancel={cancel} />;
  if (show.kind === "device-code")
    return (
      <div class="login-flow device-code">
        <p>
          Open <code class="address">{show.verificationUri}</code> and enter the code:
        </p>
        <p class="user-code">
          <code>{show.userCode}</code>
        </p>
        <p class="muted">Waiting for approval…</p>
        <p>
          <button type="button" onClick={() => void state.openAgain(name)}>
            Open the address in the browser
          </button>{" "}
          {cancel}
        </p>
      </div>
    );
  return <BrowserFlow state={state} name={name} show={show} cancel={cancel} />;
}

/** The Anthropic key, typed or pasted. Posted to the core, then cleared: it is never shown again. */
function KeyForm({ state, name, cancel }: { state: ProvidersState; name: string; cancel: preact.JSX.Element }) {
  const key = useSignal("");
  return (
    <form
      class="login-flow key"
      onSubmit={async (event) => {
        event.preventDefault();
        const text = key.value;
        key.value = "";
        await state.paste(name, text);
      }}
    >
      <Field label={`${providerTitle(name)} API key`}>
        <input type="password" autoComplete="off" spellcheck={false} value={key.value} onInput={(e) => (key.value = e.currentTarget.value)} />
      </Field>
      <p>
        <button type="submit">Save key</button> {cancel}
      </p>
    </form>
  );
}

function BrowserFlow({
  state,
  name,
  show,
  cancel,
}: {
  state: ProvidersState;
  name: string;
  show: Extract<NonNullable<LoginView["show"]>, { kind: "browser" }>;
  cancel: preact.JSX.Element;
}) {
  const pasted = useSignal("");
  return (
    <div class="login-flow browser">
      <p>{show.opened ? "Your browser was opened to sign in with your ChatGPT account. If it did not open, use this address:" : "Sign in with your ChatGPT account at this address:"}</p>
      <p>
        <code class="address">{show.url}</code>
      </p>
      <p class="muted">
        {show.listening
          ? `Waiting for the browser to come back to ${show.callback}.`
          : `Port ${new URL(show.callback).port} is in use, so the browser cannot hand the sign-in back by itself: paste the address it ended on below.`}
      </p>
      <p>
        <button type="button" onClick={() => void state.openAgain(name)}>
          Open the address in the browser
        </button>{" "}
        {cancel}
      </p>
      <form
        onSubmit={async (event) => {
          event.preventDefault();
          if (await state.paste(name, pasted.value)) pasted.value = "";
        }}
      >
        <Field label="Address the browser ended on">
          <input value={pasted.value} placeholder="http://localhost:1455/auth/callback?code=…" onInput={(e) => (pasted.value = e.currentTarget.value)} />
        </Field>
        <p>
          <button type="submit">Finish sign-in</button>
        </p>
      </form>
      <p class="muted">Quartermaster signs in as the Codex command line does and is not an approved OpenAI partner; OpenAI may stop this at any time.</p>
    </div>
  );
}
