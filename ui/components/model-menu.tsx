/** Composer controls apply to the next message. The model menu and native
 * thinking selector support keyboard input. Context windows use radio buttons. */
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { TargetedKeyboardEvent } from "preact";
import { catalogue, displayedEffort, levelName, loadCatalogue, refreshingModels, modelName, PROVIDER_LABEL, shortTokens } from "../state/model-menu.ts";
import type { LiveSession, ModelChoice, ModelSwitch } from "../state/sessions.ts";

const ITEMS = '[role="menuitemradio"]:not([aria-disabled="true"]), [role="menuitem"]';

function Chevron() {
  return (
    <svg class="caret" width="14" height="14" viewBox="0 0 16 16" aria-hidden="true" fill="none">
      <path d="M3.5 5.75 8 10.25l4.5-4.5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" />
    </svg>
  );
}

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
    // A catalogue response must not steal focus from an item the user already chose.
    if (items.some(item => item === document.activeElement)) return;
    const current = items.find(item => item.dataset.current === "true");
    // While loading or empty, the menu itself must still receive Escape and Tab.
    const target = choice?.auto === null ? items[0] : current ?? items[0];
    (target ?? menu.current).focus();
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
        aria-disabled={busy || session.switching.value}
        title={`${modelName(choice.provider, choice.model)}. ${busy ? "The model can be switched when the turn ends" : "Switch the model from the next message"}`}
        onClick={() => {
          if (session.switching.value) return;
          if (!open) void loadCatalogue();
          setOpen(!open);
        }}
        onKeyDown={(event) => {
          if (session.switching.value) return;
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            void loadCatalogue();
            setOpen(true);
          }
        }}
      >
        {/* The id, as the head and the tab name it: the listed name came only once the menu had loaded, so the label changed under the developer (critique live#11). */}
        <span class="model-label">{session.switching.value ? "Choosing…" : (choice.auto ? "Auto · " : "") + choice.model}</span>
        <Chevron />
      </button>
      {open && (
        <div id="model-menu" ref={menu} tabIndex={-1} role="menu" aria-label="Model" class="model-popover" onKeyDown={onKeyDown}>
          {choice.auto !== undefined && <div role="group" aria-label="Auto" class="model-group">
            <div class="model-group-name" aria-hidden="true">Auto · before each message</div>
            {choice.auto === null && <Item id="manual" checked label="Manual" detail="Keep this model" onPick={() => close()} />}
            {(["economy", "balanced", "quality"] as const).map(mode =>
              <Item key={mode} id={"auto:" + mode} checked={choice.auto === mode}
                label={{ economy: "Economy", balanced: "Balanced", quality: "Maximum quality" }[mode]}
                detail={{ economy: "Cost per success", balanced: "Cost and time", quality: "Pass rate" }[mode]}
                onPick={() => pick({ auto: mode })} />)}
            {choice.auto && <Item id="manual" checked={false} label="Keep this model" detail="Turn off Auto"
              onPick={() => pick({ provider: choice.provider, model: choice.model })} />}
          </div>}
          <Models choice={choice} pick={pick} />
          {catalogue.value && <button type="button" role="menuitem" class="model-item" tabIndex={-1}
            aria-disabled={refreshingModels.value} onClick={() => void loadCatalogue(true)}>
            <span class="label">{refreshingModels.value ? "Refreshing…" : "Refresh models"}</span>
          </button>}
        </div>
      )}
    </div>
  );
}

type RowProps = { choice: ModelChoice; pick: (change: ModelSwitch) => void };

/** One radio item of the menu. */
function Item({ checked, label, id, detail, onPick }: { checked: boolean; label: string; id: string; detail?: string; onPick: () => void }) {
  return (
    <div
      role="menuitemradio"
      aria-checked={checked}
      data-current={checked ? "true" : undefined}
      data-model={id}
      title={id}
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

/**
 * The roles the session's settings map (milestone twelve, ADR-0026), first: each names its model, through the
 * pin when there is one. Picking one switches to its model, recorded as chosen for the role.
 */
function Roles({ choice, pick }: RowProps) {
  const roles = choice.roles ?? [];
  if (roles.length === 0) return null;
  return (
    <div role="group" aria-label="Roles" class="model-group model-roles">
      <div class="model-group-name" aria-hidden="true">
        Roles{choice.pin ? ` (pinned to ${choice.pin})` : ""}
      </div>
      {roles.map(({ role, provider, model }) => {
        const current = choice.auto === undefined && choice.role === role && choice.provider === provider && choice.model === model;
        return (
          <Item
            checked={current}
            label={role}
            id={`role:${role}`}
            detail={`${provider}/${model}`}
            onPick={() => (current ? undefined : pick({ role }))}
          />
        );
      })}
    </div>
  );
}

/** Every model of every provider logged in to, grouped by provider, after the roles. */
function Models({ choice, pick }: RowProps) {
  const providers = catalogue.value;
  if (!providers) return <p class="model-note">Listing the models…</p>;
  if (providers.length === 0) return <p class="model-note">No provider is logged in.</p>;
  return (
    <>
      <Roles choice={choice} pick={pick} />
      {/* One item is checked: the role in effect when the menu lists it, else the model itself. */}
      {providers.map((group) => (
        <div key={group.provider} role="group" aria-label={PROVIDER_LABEL[group.provider] ?? group.provider} class="model-group">
          <div class="model-group-name" aria-hidden="true">
            {PROVIDER_LABEL[group.provider] ?? group.provider}
          </div>
          {group.problem && <p role="status" class="model-note">
            {group.models.length > 0 && "Showing cached models. "}{group.problem}
          </p>}
          {group.models.map((model) => {
            const onRole = (choice.roles ?? []).some((each) => each.role === choice.role);
            const current = choice.auto === undefined && !onRole && group.provider === choice.provider && model.id === choice.model;
            const top = model.contextWindows.at(-1);
            return (
              <Item key={model.id}
                checked={current}
                label={model.name}
                id={model.id}
                detail={model.contextWindows.length === 1 && top ? shortTokens(top.tokens) : undefined}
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

/** Show the selected effort even when it cannot be changed. */
export function ThinkingControl({ session }: { session: LiveSession }) {
  const choice = session.modelChoice.value;
  if (!choice) return null;
  const label = levelName(displayedEffort(choice));
  if (choice.thinkingLevels.length < 2 || session.busy.value) {
    return <span class="thinking-control thinking-fixed" title={`Thinking level · ${label}`}><span class="hints">Thinking level: </span>{label}</span>;
  }
  return (
    <span class="thinking-control" title={`Thinking level · ${label}`}>
      <select
        aria-label="Thinking level"
        value={choice.thinking}
        // Native disabled drops keyboard focus on every arrow key. Keep the
        // select in tab order while the core acknowledges the previous choice.
        aria-disabled={session.switching.value}
        onPointerDown={event => {
          if (session.switching.peek()) event.preventDefault();
        }}
        onKeyDown={event => {
          if (session.switching.peek() && event.key !== "Tab" && event.key !== "Escape") event.preventDefault();
        }}
        onChange={event => {
          if (session.switching.peek()) {
            event.currentTarget.value = choice.thinking;
            return;
          }
          const thinking = event.currentTarget.value;
          if (thinking !== choice.thinking) void session.switchModel({ provider: choice.provider, model: choice.model, thinking, ...keptWindow(choice) });
        }}
      >
        {choice.thinkingLevels.map(level => <option key={level} value={level}>{levelName(level)}</option>)}
      </select>
      <Chevron />
    </span>
  );
}

/** The context window for the next message: hidden when the model offers one, and while a turn runs. */
export function ContextControl({ session }: { session: LiveSession }) {
  const choice = session.modelChoice.value;
  if (!choice || choice.contextWindows.length < 2 || session.busy.value) return null;
  return (
    <Segments
      label="Context window"
      name={`context-${session.id}`}
      options={choice.contextWindows.map((window) => ({ value: String(window.tokens), text: shortTokens(window.tokens) }))}
      value={choice.contextLimit ? String(choice.contextLimit.tokens) : undefined}
      onPick={(tokens) => void session.switchModel({ provider: choice.provider, model: choice.model, thinking: choice.thinking, contextWindow: Number(tokens) })}
    />
  );
}

/** Radio buttons drawn as one segmented control: a click or an arrow key picks. */
function Segments({ label, name, options, value, onPick }: { label: string; name: string; options: { value: string; text: string }[]; value: string | undefined; onPick: (value: string) => void }) {
  return (
    <span class="segments" role="radiogroup" aria-label={label} title={label}>
      {options.map((option) => (
        <label class="segment">
          <input type="radio" name={name} value={option.value} checked={option.value === value} onChange={() => option.value !== value && onPick(option.value)} />
          <span>{option.text}</span>
        </label>
      ))}
    </span>
  );
}

/** The window in effect, kept when only the thinking level changes; none when it is not one the model offers (the price table's). */
function keptWindow(choice: ModelChoice): { contextWindow?: number } {
  const tokens = choice.contextLimit?.tokens;
  return tokens !== undefined && choice.contextWindows.some((window) => window.tokens === tokens) ? { contextWindow: tokens } : {};
}
