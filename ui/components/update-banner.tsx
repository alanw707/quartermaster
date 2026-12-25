/**
 * The quiet banner at the foot of the sidebar when a newer version of an npm
 * install is out (state/update.ts): "Quartermaster X.Y.Z is ready", with
 * Restart to update, the release notes, and Later. While a session runs, Restart
 * asks: restart when they finish, or now (which ends their turns). A restart
 * the core held back, because the registry did not confirm the version just
 * before quitting, says why. A failed update says so at the next launch, with its log.
 */
import { laterFor, restartToUpdate, runningAsk, update, updateAction, updateProblem } from "../state/update.ts";

const sessions = (n: number) => (n === 1 ? "1 session is" : `${n} sessions are`);

/** Whether the banner has something to say. It sits in the sidebar, so the sidebar's button marks it while that is hidden. */
export function updateShows(): boolean {
  const state = update.value;
  if (!state) return false;
  return !!state.failure || !!state.applying || (state.available && state.canUpdate && !!state.latest && laterFor.value !== state.latest);
}

export function UpdateBanner() {
  const state = update.value;
  if (!state) return null;
  const problem = updateProblem.value && (
    <p class="update-problem" role="alert">
      {updateProblem.value}
    </p>
  );

  if (state.failure) {
    return (
      <section class="update-banner failed" aria-label="Update" aria-live="polite">
        <p>
          <strong>The update to {state.failure.version} did not install.</strong> {state.failure.message}. This is still {state.current}.
        </p>
        <p class="update-actions">
          <button type="button" onClick={() => updateAction("log")}>
            Open log
          </button>
          <button type="button" onClick={() => updateAction("dismiss")}>
            Dismiss
          </button>
        </p>
        {problem}
      </section>
    );
  }

  const applying = state.applying;
  // Once waiting or restarting, shown whatever a later check says, so Cancel stays in reach.
  if (!updateShows()) return null;
  const asking = runningAsk.value;
  return (
    <section class="update-banner" aria-label="Update" aria-live="polite">
      <p>
        <strong>Quartermaster {state.latest} is ready</strong>{" "}
        <a
          href={state.notes ?? "#"}
          class="update-notes"
          onClick={(event) => {
            event.preventDefault();
            void updateAction("notes");
          }}
        >
          What's new
        </a>
      </p>
      {!applying && state.refused && <p class="muted">Did not restart: {state.refused.message}.</p>}
      {applying?.state === "restarting" ? (
        <p class="muted">Restarting to update…</p>
      ) : applying?.state === "waiting" ? (
        <>
          <p class="muted">Restarting when {applying.running === 1 ? "the running session finishes" : `${applying.running} running sessions finish`}.</p>
          <p class="update-actions">
            <button type="button" onClick={() => updateAction("cancel")}>
              Cancel
            </button>
          </p>
        </>
      ) : asking !== null ? (
        <>
          <p>{sessions(asking)} running. Restarting ends {asking === 1 ? "its turn" : "their turns"}.</p>
          <p class="update-actions">
            <button type="button" class="primary" onClick={() => restartToUpdate("idle")}>
              Restart when {asking === 1 ? "it finishes" : "they finish"}
            </button>
            <button type="button" class="danger" onClick={() => restartToUpdate("now")}>
              Restart now
            </button>
            <button type="button" class="link" onClick={() => (runningAsk.value = null)}>
              Not now
            </button>
          </p>
        </>
      ) : (
        <p class="update-actions">
          <button type="button" class="primary" onClick={() => restartToUpdate()}>
            Restart to update
          </button>
          <button type="button" class="link" onClick={() => (laterFor.value = state.latest)}>
            Later
          </button>
        </p>
      )}
      {problem}
    </section>
  );
}
