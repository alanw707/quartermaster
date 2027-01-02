/** Draft and history follow the session; completion menus belong to the focused textarea. */
import { CHAT_IMAGE_TYPES, MAX_CHAT_IMAGES, chatImageSrc } from "../../src/chat-image.ts";
import { ComposerGrip, composerLines } from "./panes.tsx";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { TargetedKeyboardEvent } from "preact";
import { commandIn, commandChoices, completingAt, fileChoices, type Choice, type Completing } from "../state/composer.ts";
import { displayedEffort, modelName, shortTokens, levelName } from "../state/model-menu.ts";
import type { LiveSession, QueuedMessage } from "../state/sessions.ts";
import { shellReady } from "../state/shell-ready.ts";
import { Field, ProblemLine } from "./common.tsx";
import { DELIVERY } from "./exchange.tsx";
import { ContextControl, ModelMenu, ThinkingControl } from "./model-menu.tsx";
import { answerableDecisionKey, goalRequest, DEFAULT_GOAL_TOKENS } from "../../src/studio.ts";
import { DraftPanel } from "./saved-draft.tsx";
import { StudioButton, Icon, pickHint, PickTag } from "./studio.tsx";
import { focusWaitingPrompt } from "./permission-prompt.tsx";

type Menu = { completing: Completing; choices: Choice[]; selected: number };

/** The id of a menu's nth choice. */
const option = (n: number) => `completion-${n}`;

/** The caret is on the text's first line (↑ would leave it) or its last (↓ would). */
const onFirstLine = (text: string, caret: number) => !text.slice(0, caret).includes("\n");
const onLastLine = (text: string, caret: number) => !text.slice(caret).includes("\n");

export function Composer({ session, local, jobAction }: { session: LiveSession; local?: (text: string) => (() => void) | undefined; jobAction?: (text: string) => (() => void) | undefined }) {
  const busy = session.busy.value;
  const choice = session.modelChoice.value;
  const [optionsFor, setOptionsFor] = useState<string>();
  const compact = !!local && !!choice;
  const expanded = optionsFor === session.id;
  const limit = choice?.contextLimit?.tokens;
  const summary = choice && [modelName(choice.provider, choice.model), levelName(displayedEffort(choice)), limit && shortTokens(limit) + " context"].filter(Boolean).join(" · ");
  const asking = session.asking.value;
  const request = session.budgetWaiting.value ? "budget" : "permission";
  const draft = session.draft.value;
  const images = session.draftImages.value;
  const goal = !session.start?.chatOnly && !images.length && goalRequest(draft) !== undefined;
  const answering = !busy && !goal && !images.length && !commandIn(draft) && answerableDecisionKey(session.run.value);
  const goalRole = goal && choice?.roles?.find(role => role.role === "goal");
  const attaching = session.readingImage.value || session.submitting.value;
  const fileInput = useRef<HTMLInputElement>(null);
  const stoppedAt = useRef(-Infinity);
  const area = useRef<HTMLTextAreaElement>(null);
  const draftButton = useRef<HTMLButtonElement>(null);
  const [draftFor, setDraftFor] = useState<string>();
  const draftOpen = draftFor === session.id;
  const draftClose = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => { if (draftOpen) draftClose.current?.focus(); }, [draftOpen]);
  const closeDraft = () => { setDraftFor(undefined); draftButton.current?.focus(); };
  const [menu, setMenu] = useState<Menu | undefined>(undefined);
  /** Each lookup's number: an answer to an older one is dropped. */
  const asked = useRef(0);
  const lookup = useRef<AbortController | undefined>(undefined);
  /** Where to put the caret once the draft set by a pick or ↑/↓ is rendered. */
  const caretTo = useRef<number | undefined>(undefined);

  useEffect(() => {
    void session.loadCommands();
    return () => lookup.current?.abort();
  }, [session]);

  useLayoutEffect(() => {
    const at = caretTo.current;
    if (at === undefined || !area.current) return;
    caretTo.current = undefined;
    area.current.setSelectionRange(at, at);
  });

  // A refresh in another window can change an already open command menu.
  const commands = session.commands.value;
  useLayoutEffect(() => {
    setMenu(current => {
      if (current?.completing.kind !== "command") return current;
      const choices = commandChoices(commands, current.completing.query);
      return choices.length ? { ...current, choices, selected: 0 } : undefined;
    });
  }, [commands]);

  // The choice picked by ↑/↓ stays in view in a long menu.
  useEffect(() => {
    if (menu) document.getElementById(option(menu.selected))?.scrollIntoView({ block: "nearest" });
  }, [menu]);

  const close = () => {
    asked.current++;
    lookup.current?.abort();
    setMenu(undefined);
  };

  /** Look again at what the caret completes, and open, refill or close the menu. */
  const complete = async (text: string, caret: number) => {
    if (!session.start?.chatOnly && goalRequest(text) !== undefined) return close();
    const completing = completingAt(text, caret);
    if (!completing || (completing.kind === "command" && session.draftImages.peek().length > 0)) return close();
    close();
    const mine = asked.current;
    let choices: Choice[];
    try {
      if (completing.kind === "command") {
        await session.loadCommands();
        choices = commandChoices(session.commands.value, completing.query);
      } else {
        lookup.current = new AbortController();
        choices = fileChoices(await session.files(completing.query, lookup.current.signal));
      }
    } catch {
      // A lookup aborted or refused: no menu. The composer still works without one.
      choices = [];
    }
    if (mine !== asked.current) return;
    setMenu(choices.length > 0 ? { completing, choices, selected: 0 } : undefined);
  };

  const setDraft = (text: string, caret: number) => {
    session.draft.value = text;
    caretTo.current = caret;
  };

  /** False only for an already completed command, so Enter can submit it. */
  const pick = (choice: Choice): boolean => {
    const { from, kind, query } = menu!.completing;
    const input = area.current;
    const current = input && completingAt(input.value, input.selectionStart);
    if (!input || input.selectionStart !== input.selectionEnd || input.value !== draft ||
        current?.from !== from || current.kind !== kind || current.query !== query) {
      close();
      return true; // Consume Enter rather than sending a stale choice.
    }
    const caret = input.selectionStart;
    if (draft.slice(from, caret) === choice.insert && !choice.more) return false;
    const text = draft.slice(0, from) + choice.insert + draft.slice(caret);
    const at = from + choice.insert.length;
    setDraft(text, at);
    if (choice.more) void complete(text, at);
    else close();
    return true;
  };

  /** ↑ or ↓ through the session's earlier messages; true when it moved. */
  const walk = (back: boolean, caret: number): boolean => {
    const history = session.history.value;
    const at = session.historyAt.value;
    const walking = at !== undefined && draft === history[at];
    if (back) {
      if (!(draft === "" || walking) || !onFirstLine(draft, caret)) return false;
      const next = walking ? at - 1 : history.length - 1;
      if (next < 0) return walking;
      session.historyAt.value = next;
      setDraft(history[next]!, history[next]!.length);
      return true;
    }
    if (!walking || !onLastLine(draft, caret)) return false;
    const next = at + 1;
    session.historyAt.value = next < history.length ? next : undefined;
    const text = history[next] ?? "";
    setDraft(text, text.length);
    return true;
  };

  const reviewRequest = () => {
    close();
    focusWaitingPrompt();
  };

  const manage = !images.length && !attaching && !session.pick.value ? jobAction?.(draft) : undefined;
  const answerLocally = !images.length && !answering && !attaching && !session.pick.value && !session.run.value
    ? local?.(draft) : undefined;
  const submitOrReview = (modified = false) => {
    if ((manage || (answerLocally && !modified)) && draft === session.draft.peek()) {
      close();
      session.dropSuggestion();
      session.draft.value = "";
      if (manage) manage(); else answerLocally!();
      area.current?.focus();
      return;
    }
    if (session.asking.peek()) reviewRequest();
    else void session.submit(busy ? !modified : modified);
  };

  const picked = session.pick.value;
  const onKeyDown = (event: TargetedKeyboardEvent<HTMLTextAreaElement>) => {
    if (event.isComposing) return;
    const plain = !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey;
    const caret = event.currentTarget.selectionStart;
    // Review takes precedence over completions: it must not change the draft.
    if (event.key === "Enter" && !event.shiftKey && !event.altKey && session.asking.peek() && !manage) {
      event.preventDefault();
      reviewRequest();
      return;
    }
    if (menu && plain) {
      const count = menu.choices.length;
      switch (event.key) {
        case "ArrowDown":
        case "ArrowUp":
          event.preventDefault();
          setMenu({ ...menu, selected: (menu.selected + (event.key === "ArrowDown" ? 1 : count - 1)) % count });
          return;
        case "Tab":
          event.preventDefault();
          pick(menu.choices[menu.selected]!);
          return;
        case "Enter":
          event.preventDefault();
          // Picking what is already written (`/end` typed whole) sends it instead.
          if (pick(menu.choices[menu.selected]!)) return;
          close();
          submitOrReview();
          return;
        case "Escape":
          event.preventDefault();
          close();
          return;
      }
    }
    // Tab takes the suggestion, only while one shows; Escape puts it away, and Tab moves on again.
    const suggested = !session.draft.peek() && !session.busy.peek() ? session.suggestion.peek() : undefined;
    if (suggested && plain && (event.key === "Tab" || event.key === "Escape")) {
      event.preventDefault();
      if (event.key === "Tab") setDraft(suggested, suggested.length);
      session.dropSuggestion();
      return;
    }
    // A held Escape that dismissed completions must not also interrupt the turn.
    // Dialogs handle Escape themselves, even before focus reaches the dialog.
    if (event.key === "Escape" && plain && !event.repeat && !event.defaultPrevented &&
        session.busy.peek() && !session.dialogs.peek().length) {
      event.preventDefault();
      close();
      void session.interrupt();
      return;
    }
    if (event.key === "Enter" && plain) {
      event.preventDefault();
      submitOrReview();
      return;
    }
    // Ctrl+Enter (⌘+Enter on a Mac): steer during a turn, otherwise send without resuming a goal.
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey) {
      event.preventDefault();
      close();
      submitOrReview(true);
      return;
    }
    if ((event.key === "ArrowUp" || event.key === "ArrowDown") && plain && caret === event.currentTarget.selectionEnd) {
      if (walk(event.key === "ArrowUp", caret)) {
        event.preventDefault();
        close();
      }
    }
  };


  return (
    <form
      id="composer"
      onSubmit={(event) => {
        event.preventDefault();
        submitOrReview();
      }}
    >
      {draftOpen && <section class="saved-draft" aria-label="Saved draft" onKeyDown={e => {
        if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closeDraft(); }
      }}>
        <div class="draft-heading">Saved draft<button type="button" ref={draftClose} onClick={closeDraft}>Close</button></div>
        <DraftPanel key={session.id} id={session.id} draft={session.draft} />
      </section>}
      <QueueChips session={session} />
      {goal && <div class="facts" role="status" id="goal-preview">
        {busy || (session.run.value && !["stopped", "complete"].includes(session.run.value.status))
          ? "A run is active. Remove the goal prefix to add work without replacing it."
          : `Goal · ${goalRole ? goalRole.provider + "/" + goalRole.model : "session model"} · ${DEFAULT_GOAL_TOKENS.toLocaleString("en-US")} tokens. Existing budgets apply. Use Run → Goal to plan it first.`}
      </div>}
      {menu && (
        <ul id="completions" role="listbox" aria-label={menu.completing.kind === "file" ? "Files" : "Commands"}>
          {menu.choices.map((choice, n) => (
            <li
              id={option(n)}
              key={choice.label}
              role="option"
              aria-selected={n === menu.selected}
              // Picked on mouse down, so the composer keeps its focus.
              onMouseDown={(event) => {
                event.preventDefault();
                pick(choice);
              }}
            >
              <span class="choice">{choice.label}</span>
              {choice.detail && <span class="detail">{` ${choice.detail}`}</span>}
            </li>
          ))}
        </ul>
      )}
      {/* One box: what is written, then what it goes with and the buttons that send it. */}
      <div class="composer-box" data-effort={choice && displayedEffort(choice)}
        // Also here, so a squeezed live foot keeps the message at the height chosen (style.css, #108).
        style={{ "--composer-lines": composerLines.value }}
        onDragOver={(event) => {
          if (event.dataTransfer?.types.includes("Files")) event.preventDefault();
        }}
        onDrop={(event) => {
          const files = event.dataTransfer?.files;
          if (!files?.length) return;
          event.preventDefault();
          close();
          void session.attachImage(files);
        }}
      >
        <ComposerGrip />
        {images.length > 0 && <div class="draft-screenshots" aria-label="Attached screenshots">
          <div class="draft-screenshots-list">
            {images.map((image, index) => (
              <div class="draft-screenshot" key={index}>
                <img src={chatImageSrc(image)} alt={`Screenshot preview ${index + 1}`} />
                <button
                  type="button"
                  disabled={attaching}
                  aria-label={`Remove screenshot ${index + 1}`}
                  title="Remove screenshot"
                  onClick={() => session.removeDraftImage(index)}
                >×</button>
              </div>
            ))}
          </div>
          <span class="draft-screenshot-count">{images.length} / {MAX_CHAT_IMAGES}</span>
        </div>}
        {picked && <PickTag pick={picked} remove={() => { session.pick.value = undefined; area.current?.focus(); }} />}
        <Field label="Message">
          <textarea
            ref={area}
            name="text"
            rows={composerLines.value}
            style={{ "--composer-lines": composerLines.value }}
            cols={80}
            value={draft}
            placeholder={session.budgetWaiting.value ? "Budget paused · Enter to review" : asking ? "Permission requested · Enter to review" : picked ? pickHint(picked) : busy ? "Queue · Ctrl+Enter to steer" : session.suggestion.value ? `${session.suggestion.value} · Tab` : session.start?.chatOnly ? "Message · Chat only" : "Message · @ file · / command"}
            aria-autocomplete="list"
            aria-describedby="composer-hints"
            aria-controls={menu ? "completions" : undefined}
            aria-activedescendant={menu ? option(menu.selected) : undefined}
            onFocus={() => { if (!session.start?.chatOnly) shellReady(session.session.cwd); }}
            onInput={(event) => {
              const target = event.currentTarget;
              if (!session.start?.chatOnly) shellReady(session.session.cwd);
              session.draft.value = target.value;
              void complete(target.value, target.selectionStart);
            }}
            onPaste={(event) => {
              const files = event.clipboardData?.files;
              if (!files?.length) return;
              event.preventDefault();
              close();
              void session.attachImage(files);
            }}
            onKeyDown={onKeyDown}
            onBlur={close}
          />
        </Field>
        {/* While a turn runs, what is written waits for the next turn (Enter) or steers it (Ctrl+Enter). Hand off and End session are the session's, in its header. */}
        <div class="composer-row">
          {/* The model, thinking level and context window the next message goes with (ADR-0018), and how full the context is. */}
          {compact && <button class="cc-options" type="button" aria-expanded={expanded}
            title={summary} aria-label={"Model settings · " + summary}
            onClick={() => setOptionsFor(expanded ? undefined : session.id)}>
            Model <svg aria-hidden="true" width="14" height="14" viewBox="0 0 16 16" fill="none">
              <path d="M3 10l5-5 5 5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
          </button>}
          {(!compact || expanded) && <span class="controls" aria-busy={session.switching.value}>
            <ModelMenu session={session} />
            <ThinkingControl session={session} />
            <ContextControl session={session} />
            {compact && limit && (busy || choice.contextWindows.length < 2) && <small>{shortTokens(limit)} context</small>}
          </span>}
          {/* The keys, for a screen reader; the placeholder says the short of it. */}
          <span class="hints" id="composer-hints">
            {asking ? (
              <>
                <kbd>Enter</kbd> reviews the {request} request
              </>
            ) : busy ? (
              <>
                <kbd>Enter</kbd> queues for later · <kbd>Ctrl</kbd>+<kbd>Enter</kbd> steers this turn
              </>
            ) : (
              <>
                {session.suggestion.value && !draft && <>Suggested message: {session.suggestion.value}. <kbd>Tab</kbd> uses it, <kbd>Esc</kbd> puts it away · </>}
                {answering ? <><kbd>Enter</kbd> answers and resumes · <kbd>Ctrl+Enter</kbd> chat only</> : <><kbd>Enter</kbd> sends</>} · <kbd>Shift</kbd>+<kbd>Enter</kbd> new line{!session.start?.chatOnly && <> · <kbd>@</kbd> file · <kbd>/</kbd> command</>}
              </>
            )}
          </span>
          <span class="buttons">
            {!session.start?.chatOnly && <StudioButton session={session}/>}
            <input ref={fileInput} type="file" multiple hidden accept={CHAT_IMAGE_TYPES.join(",")} onChange={(event) => {
              const input = event.currentTarget;
              if (input.files) void session.attachImage(input.files);
              input.value = "";
            }} />
            <button class="draft-toggle" type="button" aria-label="Drafts" title="Drafts" ref={draftButton} aria-expanded={draftOpen}
              onClick={() => setDraftFor(draftOpen ? undefined : session.id)}><Icon name="drafts"/></button>
            <button type="button" disabled={attaching || images.length >= MAX_CHAT_IMAGES} aria-label="Attach screenshot" title={`Attach up to ${MAX_CHAT_IMAGES} PNG or JPEG screenshots (up to 5 MiB each)`} onClick={() => {
              close();
              fileInput.current?.click();
            }}><Icon name="attach"/></button>
            {/* Only while a turn runs: a faded button with nothing to stop read as broken (Esc is its key). */}
            {busy && (
              <button class="stop-turn" type="button" aria-label={session.stopping.value ? "Interrupting" : "Interrupt"} title="Stop response (Esc in Message)" aria-keyshortcuts="Escape" disabled={session.stopping.value} onClick={() => { stoppedAt.current = performance.now(); void session.interrupt(); }}>
                <svg aria-hidden="true" viewBox="0 0 16 16" width="16" height="16"><rect x="2" y="2" width="12" height="12" rx="2" fill="currentColor" /></svg>
                {session.stopping.value && "Stopping…"}
              </button>
            )}
            {busy && !asking && !goal && !manage && (
              <button type="button" disabled={session.submitting.value} aria-keyshortcuts="Control+Enter Meta+Enter" title="Redirect the current reply now (Ctrl+Enter). Running commands and workers continue." onClick={event => {
                if (event.detail > 0 && performance.now() - stoppedAt.current < 500) return;
                submitOrReview(true);
              }}>
                Steer
              </button>
            )}
            {manage ? (
              <button key="jobs" type="submit" title="Choose a job here without sending a model request">Review jobs</button>
            ) : answerLocally ? (
              <button key="local" type="submit" title="Use Command center data without sending a model request">Show here</button>
            ) : asking ? (
              <button key="review" type="submit" aria-keyshortcuts="Enter Control+Enter Meta+Enter" title={`Go to the pending ${request} request`} onClick={event => {
                event.preventDefault();
                reviewRequest();
              }}>Review request</button>
            ) : (
              <button key="submit" type="submit" aria-keyshortcuts="Enter" aria-busy={session.submitting.value} disabled={session.switching.value || attaching} title={session.switching.value ? "Waiting for the model change" : session.submitting.value ? "Waiting for confirmation" : busy ? "Send after the current turn finishes (Enter)" : undefined} onClick={event => {
                // A second pointer click at Stop must not send a draft as the controls move.
                if (event.detail > 0 && performance.now() - stoppedAt.current < 500) event.preventDefault();
              }} aria-describedby={goal ? "goal-preview" : undefined}>{goal ? "Start goal" : busy ? "Queue" : answering ? "Answer & resume" : "Send"}</button>
            )}
          </span>
        </div>
      </div>
      {session.commandNotice.value && <div class="facts" role="status">{session.commandNotice.value}</div>}
      <ProblemLine problem={session.problem} />
    </form>
  );
}

/** The messages queued for the running turn, oldest first: click one to edit it, × to remove it. */
function QueueChips({ session }: { session: LiveSession }) {
  const items = session.queue.value;
  if (items.length === 0) return null;
  return (
    <ul id="queue" aria-label="Queued for the turn">
      {items.map((item) => (
        <QueueChip key={item.id} session={session} item={item} />
      ))}
    </ul>
  );
}

function QueueChip({ session, item }: { session: LiveSession; item: QueuedMessage }) {
  const [editing, setEditing] = useState<string | undefined>(undefined);
  const kind = DELIVERY[item.kind];
  const noun = item.kind === "steer" ? "steer" : "message";
  const save = () => {
    const text = editing?.trim();
    setEditing(undefined);
    if (text && text !== item.text) void session.editQueued(item.id, text);
  };
  const queuedImages = item.images ?? (item.image ? [item.image] : []);
  return (
    <li class={`chip ${item.kind}`}>
      <span class="kind">{kind}</span>{" "}
      {queuedImages.map((image, i) => <img key={i} src={chatImageSrc(image)} alt={`Queued screenshot ${i + 1}`} />)}
      {editing === undefined ? (
        <button type="button" class="chip-text" title={item.text} onClick={() => setEditing(item.text)}>
          {item.text || (queuedImages.length > 1 ? `${queuedImages.length} screenshots` : "Screenshot")}
        </button>
      ) : (
        <input
          aria-label={`Edit queued ${noun}`}
          value={editing}
          ref={(input) => input?.focus()}
          onInput={(event) => setEditing(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              save();
            } else if (event.key === "Escape") {
              event.preventDefault();
              setEditing(undefined);
            }
          }}
          onBlur={save}
        />
      )}{" "}
      {item.kind === "followUp" && item.by === undefined && editing === undefined && !session.asking.value &&
        <button type="button" class="chip-steer" disabled={session.stopping.value}
          onClick={() => void session.steerQueued(item.id)}>Steer now</button>}
      <button type="button" class="chip-remove" aria-label={`Remove queued ${noun}: ${item.text}`} onClick={() => void session.removeQueued(item.id)}>
        ×
      </button>
    </li>
  );
}
