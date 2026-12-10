/**
 * The composer's model button and menu (ADR-0018): "GPT-5.5 · Medium". It
 * opens a menu of every model of every provider logged in to, grouped by
 * provider, the current one checked; below them a row of thinking levels (for
 * a model that can reason) and a row of context windows (when the model
 * offers more than one). A choice applies from the next message. Worked by
 * keyboard alone: ↑/↓ (and Home/End) move, Enter or Space picks, Escape or a
 * click outside closes. While a turn runs the button waits for it to end.
 */
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { TargetedKeyboardEvent } from "preact";
import { buttonLabel, catalogue, loadCatalogue, PROVIDER_LABEL, shortTokens } from "../state/model-menu.ts";
import type { LiveSession, ModelChoice, ModelSwitch } from "../state/sessions.ts";

const ITEMS = '[role="menuitemradio"]:not([aria-disabled="true"])';

export function ModelMenu({ session }: { session: LiveSession }) {
  const choice = session.modelChoice.value;
  const busy = session.busy.value;
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);

  // A click outside closes it.
  useEffect(() => {
    if (!open) return;
    const outside = (event: MouseEvent) => {
      const target = event.target as Node;
      if (!menu.current?.contains(target) && !button.current?.contains(target)) setOpen(false);
    };
    document.addEventListener("mousedown", outside);
    return () => document.removeEventListener("mousedown", outside);
  }, [open]);

  // Opened: the current model has the focus (or the first item, until the models are listed). Moved before
  // the browser paints, not after: a key pressed as the menu appears must reach the menu, not the button.
  useLayoutEffect(() => {
    if (!open || !menu.current) return;
    const items = [...menu.current.querySelectorAll<HTMLElement>(ITEMS)];
    (items.find((item) => item.dataset.current === "true") ?? items[0])?.focus();
  }, [open, catalogue.value]);

  // A turn starting closes it: nothing can be switched until it ends.
  useEffect(() => {
    if (busy) setOpen(false);
  }, [busy]);

  if (!choice) return null;

  const close = (refocus = true) => {
    setOpen(false);
    if (refocus) button.current?.focus();
  };
  const pick = (change: ModelSwitch) => {
    close();
    void session.switchModel(change);
  };

  const onKeyDown = (event: TargetedKeyboardEvent<HTMLDivElement>) => {
    const items = [...(menu.current?.querySelectorAll<HTMLElement>(ITEMS) ?? [])];
    const at = items.indexOf(document.activeElement as HTMLElement);
    const move = (to: number) => {
      event.preventDefault();
      items[(to + items.length) % items.length]?.focus();
    };
    switch (event.key) {
      case "ArrowDown":
        return move(at + 1);
      case "ArrowUp":
        return move(at < 0 ? items.length - 1 : at - 1);
      case "Home":
        return move(0);
      case "End":
        return move(items.length - 1);
      case "Escape":
        event.preventDefault();
        return close();
      case "Tab":
        return close(false);
    }
  };

  return (
    <div class="model-menu">
      <button
        ref={button}
        type="button"
        class="model-button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls="model-menu"
        disabled={busy}
        title={busy ? "The model can be switched when the turn ends" : "Switch the model, thinking level or context window from the next message"}
        onClick={() => {
          if (!open) void loadCatalogue();
          setOpen(!open);
        }}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            void loadCatalogue();
            setOpen(true);
          }
        }}
      >
        {buttonLabel(choice)} <span aria-hidden="true">▾</span>
      </button>
      {open && (
        <div id="model-menu" ref={menu} role="menu" aria-label="Model" class="model-popover" onKeyDown={onKeyDown}>
          <Models choice={choice} pick={pick} />
          <ThinkingRow choice={choice} pick={pick} />
          <ContextRow choice={choice} pick={pick} />
        </div>
      )}
    </div>
  );
}

type RowProps = { choice: ModelChoice; pick: (change: ModelSwitch) => void };

/** One radio item of the menu. */
function Item({ checked, label, detail, onPick }: { checked: boolean; label: string; detail?: string; onPick: () => void }) {
  return (
    <div
      role="menuitemradio"
      aria-checked={checked}
      data-current={checked ? "true" : undefined}
      tabIndex={-1}
      class="model-item"
      onClick={onPick}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onPick();
        }
      }}
    >
      <span class="check" aria-hidden="true">
        {checked ? "✓" : ""}
      </span>
      <span class="label">{label}</span>
      {detail && <span class="detail">{detail}</span>}
    </div>
  );
}

/** Every model of every provider logged in to, grouped by provider. */
function Models({ choice, pick }: RowProps) {
  const providers = catalogue.value;
  if (!providers) return <p class="model-note">Listing the models…</p>;
  if (providers.length === 0) return <p class="model-note">No provider is logged in.</p>;
  return (
    <>
      {providers.map((group) => (
        <div role="group" aria-label={PROVIDER_LABEL[group.provider] ?? group.provider} class="model-group">
          <div class="model-group-name" aria-hidden="true">
            {PROVIDER_LABEL[group.provider] ?? group.provider}
          </div>
          {group.problem && <p class="model-note">{group.problem}</p>}
          {group.models.map((model) => {
            const current = group.provider === choice.provider && model.id === choice.model;
            const top = model.contextWindows.at(-1);
            return (
              <Item
                checked={current}
                label={model.name}
                detail={top ? shortTokens(top.tokens) : undefined}
                // Thinking and context are the server's to fit to the new model: the level as near as it allows, its default window.
                onPick={() => (current ? undefined : pick({ provider: group.provider, model: model.id }))}
              />
            );
          })}
        </div>
      ))}
    </>
  );
}

/** The thinking levels of the current model, when it can reason. */
function ThinkingRow({ choice, pick }: RowProps) {
  if (choice.thinkingLevels.length < 2) return null;
  return (
    <div role="group" aria-label="Thinking" class="model-row">
      <span class="model-row-name" aria-hidden="true">
        Thinking
      </span>
      {choice.thinkingLevels.map((level) => (
        <Item
          checked={level === choice.thinking}
          label={level}
          onPick={() => (level === choice.thinking ? undefined : pick({ provider: choice.provider, model: choice.model, thinking: level, ...keptWindow(choice) }))}
        />
      ))}
    </div>
  );
}

/** The context windows the current model offers, when it offers more than one. */
function ContextRow({ choice, pick }: RowProps) {
  if (choice.contextWindows.length < 2) return null;
  return (
    <div role="group" aria-label="Context window" class="model-row">
      <span class="model-row-name" aria-hidden="true">
        Context
      </span>
      {choice.contextWindows.map((window) => {
        const checked = window.tokens === choice.contextLimit?.tokens;
        return (
          <Item
            checked={checked}
            label={shortTokens(window.tokens)}
            onPick={() => (checked ? undefined : pick({ provider: choice.provider, model: choice.model, thinking: choice.thinking, contextWindow: window.tokens }))}
          />
        );
      })}
    </div>
  );
}

/** The window in effect, kept when only the thinking level changes; none when it is not one the model offers (the price table's). */
function keptWindow(choice: ModelChoice): { contextWindow?: number } {
  const tokens = choice.contextLimit?.tokens;
  return tokens !== undefined && choice.contextWindows.some((window) => window.tokens === tokens) ? { contextWindow: tokens } : {};
}
