/**
 * What is done to a session as a whole, and what it runs on: Hand off, End session and the start's
 * facts, behind one button beside the tabs. The tab names the session and the composer its model, so a
 * header row saying both again only took height from the conversation.
 */
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import { endStatus } from "../state/session-words.ts";
import { go } from "../state/route.ts";
import { sessionName } from "../state/session-list.ts";
import type { LiveSession } from "../state/sessions.ts";
import { StartFacts } from "./common.tsx";

export function SessionMenu({ session }: { session: LiveSession }) {
  const menu = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const s = session.session;
  const transfer = session.start?.lead && [...session.workers.value.values()].some(w => w.state === "running");
  const ended = session.ended.value;
  const folder = session.start?.chatOnly ? "Chat only · No project access" : s.cwd ?? "?";
  const worktree = session.start?.worktree;
  const status = ended === undefined ? (s.status === "running" ? undefined : s.status) : endStatus(ended);
  const close = () => menu.current?.hidePopover();
  return (
    <>
      <button ref={trigger} type="button" class="session-menu-trigger" popovertarget="session-menu" aria-label="Session menu" title="Hand off, end or see what this session runs on">
        <svg width="18" height="18" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true"><circle cx="4" cy="10" r="1.6" /><circle cx="10" cy="10" r="1.6" /><circle cx="16" cy="10" r="1.6" /></svg>
      </button>
      <div ref={menu} id="session-menu" popover="auto" role="group" aria-label="Session menu" onKeyDown={event => {
        // Not also the composer's or a panel's Escape: this one only closes the menu (#111).
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        close();
        trigger.current?.focus();
      }}>
        {session.running && (
          <div class="session-actions">
            {transfer && <button type="button" title="Continue in fresh context while jobs keep running"
              onClick={() => { close(); void session.handOff(true); }}>Hand off now</button>}
            {session.start?.chatOnly ? <button type="button" onClick={() => go({ view: "new", fromChat: s.id })}>Start project work</button> : <button
              type="button"
              disabled={session.busy.value && !transfer}
              title={transfer ? "Keep jobs running and send their results to the next session" : session.busy.value ? "Available when the turn ends" : "Draft a Handoff and start the next session from it"}
              onClick={() => { close(); void session.handOff(); }}
            >
              {transfer ? "Hand off after jobs finish" : "Hand off"}
            </button>}
            <EndSession end={() => { close(); void session.end(); }} />
          </div>
        )}
        <strong>{sessionName(s.id, s)}</strong>
        <p class="facts">
          {`${s.provider ?? "?"}, ${s.model ?? "?"} in ${folder}`}
          {worktree && <span class="branch" title={`worktree of ${worktree.repo}`}>{` · ${worktree.branch}`}</span>}
          {status && ` · ${status}`}
        </p>
        <StartFacts start={session.start} />
      </div>
    </>
  );
}

/**
 * End session, asked in place: the first press turns it into "End session? Yes No" (no browser
 * confirm: the app runs in a webview), as the sidebar's Delete does. The focus follows the control.
 */
function EndSession({ end }: { end: () => void }) {
  const [asking, setAsking] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const yes = useRef<HTMLButtonElement>(null);
  const pressed = useRef(false);
  // Before the next paint, so a key pressed right after the question appears already reaches it (#111).
  useLayoutEffect(() => {
    if (pressed.current) (asking ? yes : button).current?.focus();
  }, [asking]);
  const ask = (now: boolean) => {
    pressed.current = true;
    setAsking(now);
  };
  if (!asking) {
    return (
      <button ref={button} type="button" class="danger" onClick={() => ask(true)}>
        End session
      </button>
    );
  }
  return (
    <span class="end-confirm" role="group" aria-label="End session?" onKeyDown={(event) => {
      if (event.key !== "Escape") return;
      // Not also the composer's or a panel's Escape: this one only takes back the question (#111).
      event.preventDefault();
      event.stopPropagation();
      ask(false);
    }}>
      End session?
      <button
        ref={yes}
        type="button"
        class="danger"
        onClick={() => {
          setAsking(false);
          end();
        }}
      >
        Yes
      </button>
      <button type="button" onClick={() => ask(false)}>
        No
      </button>
    </span>
  );
}
