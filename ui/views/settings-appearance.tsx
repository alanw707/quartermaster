/**
 * Settings → Appearance (#121): the design, light or dark, an accent and the
 * conversation's layout. A pick shows on the page at once, in every open
 * window, and is saved to the user's settings, so every window opens in it.
 */
import { Loading } from "../components/common.tsx";
import type { ComponentChildren } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { post } from "../api.ts";
import { messageOf } from "../format.ts";
import { accentShades, APPEARANCE_NAMES, DEFAULT_APPEARANCE, DENSITIES, DESIGNS, MARK_STYLES, MESSAGE_STYLES, MODES, STEP_STYLES, type Appearance as Look } from "../../src/appearance.ts";
import { apply, fromRows, remoteLook, savingHere, share } from "../state/appearance.ts";
import { canZoom, setZoom, zoom, zoomError } from "../state/zoom.ts";
import { ZOOMS } from "../../src/zoom.ts";
import { ErrorLine, useFresh } from "../components/settings-parts.tsx";
import { TaskMark } from "../components/tool-card.tsx";

/** What each design changes, under its name. */
const CAPTION: Record<Look["design"], string> = {
  classic: "The default look",
  watch: "A timed log, brass, numbered tasks",
  book: "Black and paper, labelled tasks",
  transit: "Navy, colour-coded tasks",
  standard: "Familiar chat, bordered steps",
};

/** Each design's own accent on a light page, the custom picker's first colour. */
const DESIGN_ACCENT: Record<Look["design"], string> = { classic: "#3346c8", watch: "#8a5112", book: "#1b1b1b", transit: "#2c5bc7", standard: "#1d4ed8" };

/** The layout each design was drawn with; picking the design sets it, and any of it can change after. */
const DESIGN_LAYOUT: Record<Look["design"], Pick<Look, "times" | "messages" | "steps" | "marks">> = {
  classic: { times: false, messages: "bubble", steps: "rows", marks: "none" },
  watch: { times: true, messages: "line", steps: "rows", marks: "numbers" },
  book: { times: false, messages: "bubble", steps: "rows", marks: "cues" },
  transit: { times: false, messages: "bubble", steps: "rows", marks: "dots" },
  standard: { times: false, messages: "bubble", steps: "cards", marks: "none" },
};

/** One line under each layout choice, saying what it changes. */
const HELP: Partial<Record<keyof Look, string>> = {
  messages: "How your own messages sit in the conversation.",
  steps: "How each tool call the model makes is drawn.",
  marks: "A background command keeps one mark in the chat and in Activity, so you can tell which is which. Labels read like a prompt book's cues.",
  density: "The space between turns and steps.",
  mode: "Match Windows follows Windows' own light or dark setting, and changes with it.",
};

const ACCENTS: [string, string][] = [["Brass", "#a9761c"], ["Ink blue", "#3346c8"], ["Sea green", "#2f7d6b"], ["Violet", "#7c3aed"], ["Slate", "#475569"]];
const KEYS = Object.keys(DEFAULT_APPEARANCE) as (keyof Look)[];
const name = (choice: string) => APPEARANCE_NAMES[choice] ?? choice;
const isPreset = (hex: string | null) => ACCENTS.some(([, preset]) => preset === hex);

export function Appearance() {
  const config = useFresh<any>("/api/config");
  const [look, setLook] = useState<Look | undefined>();
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  /** What the last design pick or reset changed, as it was before, which Undo puts back until the next change. */
  const [undo, setUndo] = useState<{ before: Partial<Look>; what: string } | undefined>();
  /** The custom colour, remembered while a preset is picked, and whether the accent came from it. */
  const [customHex, setCustomHex] = useState<string | undefined>();
  const [fromCustom, setFromCustom] = useState(false);
  /** What the user file holds, and the look the user last asked for; saving walks the one to the other. */
  const saved = useRef<Look | undefined>(undefined);
  const wanted = useRef<Look | undefined>(undefined);
  const busy = useRef(false);
  /** The look a failed save wanted, which Try again saves again. */
  const failed = useRef<Look | undefined>(undefined);
  /** How many saves have finished; each one shows "Saved" for its own two seconds. */
  const [saves, setSaves] = useState(0);
  const [justSaved, setJustSaved] = useState(false);
  useEffect(() => {
    if (saves === 0) return;
    setJustSaved(true);
    const timer = setTimeout(() => setJustSaved(false), 2000);
    return () => clearTimeout(timer);
  }, [saves]);
  // Another window picked a look and saved it: show it, and take it as what the file holds.
  // Only a message that arrives while this screen is open: one from before it opened is in the file it read.
  const opened = useRef(performance.now());
  const message = remoteLook.value;
  const remote = message && message.at > opened.current ? message.look : undefined;
  useEffect(() => {
    if (!remote) return;
    saved.current = remote;
    // A pick of this window's own that is still saving wins; it is saved next, over the other window's.
    if (busy.current && wanted.current && KEYS.some((k) => wanted.current![k] !== remote[k])) { apply(wanted.current); return; }
    wanted.current = remote;
    apply(remote);
    setLook(remote);
    setUndo(undefined);
  }, [remote]);
  if (config.error) return <ErrorLine message={config.error} />;
  if (!config.data) return <Loading />;
  saved.current ??= fromRows(config.data.settings);
  const shown = look ?? saved.current;

  /**
   * Saves every key that differs from the file in one request, which the
   * server writes all or nothing; picks made meanwhile wait for the next one,
   * so the controls never lock and keyboard focus stays put. If a save fails,
   * the page goes back to what the file holds and says so.
   */
  const flush = async () => {
    if (busy.current) return;
    busy.current = true;
    savingHere.value = true;
    setSaving(true);
    try {
      for (;;) {
        const want = wanted.current!, have = saved.current!;
        // Another window's save may land while this one waits: what the file holds is what is in saved.current after it.
        const keys = KEYS.filter((k) => want[k] !== have[k]);
        if (keys.length === 0) break;
        await post("/api/config", { layer: "user", changes: keys.map((k) => ({ key: `desktop.appearance.${k}`, value: want[k] })) });
        saved.current = { ...saved.current!, ...Object.fromEntries(keys.map((k) => [k, want[k]])) };
      }
      // Other windows take only a look the file holds, once it holds all of it.
      share(saved.current!);
      setSaves((n) => n + 1);
    } catch (e) {
      failed.current = wanted.current;
      wanted.current = saved.current;
      setLook(saved.current);
      apply(saved.current!);
      setError(`Couldn't save your appearance, so the page is back to the look you last saved. ${messageOf(e)}`);
    } finally {
      busy.current = false;
      savingHere.value = false;
      setSaving(false);
    }
  };

  const change = (change: Partial<Look>, undoable?: string) => {
    const before = wanted.current ?? shown;
    const next = { ...before, ...change };
    const was = Object.fromEntries(KEYS.filter((k) => k in change && before[k] !== next[k]).map((k) => [k, before[k]])) as Partial<Look>;
    setUndo(undoable && Object.keys(was).length > 0 ? { before: was, what: undoable } : undefined);
    wanted.current = next;
    setLook(next);
    apply(next);
    setError("");
    void flush();
  };

  const radios = <K extends keyof Look>(key: K, choices: readonly string[], label: string) => (
    <fieldset class="look-choice">
      <legend>{label}</legend>
      <div class="look-segments">
        {choices.map((choice) => (
          <label key={choice}>
            <input type="radio" name={`look-${key}`} checked={shown[key] === choice} onChange={() => change({ [key]: choice } as Partial<Look>)} />
            <span>{name(choice)}</span>
          </label>
        ))}
      </div>
      {HELP[key] && <p class="setting-help">{HELP[key]}</p>}
    </fieldset>
  );

  const custom = shown.accent !== null && (fromCustom || !isPreset(shown.accent));
  const picker = customHex ?? (shown.accent !== null && !isPreset(shown.accent) ? shown.accent : undefined);
  /** The custom colour to use: the one picked before, else the accent the page shows now, so nothing changes until the user picks. */
  const customValue = (): string => {
    if (picker) return picker;
    // A picked colour as picked, not the shade the page shows it in; else the design's own accent as a light page has it.
    return shown.accent ?? DESIGN_ACCENT[shown.design];
  };
  const alarm = shown.accent ? nearAlarm(shown.accent, shown.design) : undefined;
  const shades = custom && shown.accent ? accentShades(shown.accent) : undefined;
  const pickCustom = (hex: string) => { setCustomHex(hex); setFromCustom(true); change({ accent: hex }); };
  const layout = [name(shown.messages), name(shown.steps), shown.marks === "none" ? "No marks" : name(shown.marks), name(shown.density), shown.times ? "Times" : undefined].filter(Boolean).join(" · ");

  return (
    <section class="appearance" aria-label="Appearance">
      <p class="muted">The same in every project. Changes show at once here and in Quartermaster's other open windows, and every window opens in them.</p>

      <Preview times={shown.times} />

      <fieldset class="look-choice">
        <legend>Design</legend>
        <div class="look-designs">
          {DESIGNS.map((design) => (
            <label key={design} class="look-design">
              <input type="radio" name="look-design" checked={shown.design === design}
                onChange={() => change({ design, ...DESIGN_LAYOUT[design] }, `${name(design)} and its layout`)} />
              <span class="look-swatch" data-look={design} aria-hidden="true"><i /><b /><u /></span>
              <span class="look-name">{name(design)}</span>
              <span class="look-caption">{CAPTION[design]}</span>
            </label>
          ))}
        </div>
      </fieldset>

      {radios("mode", MODES, "Light or dark")}

      {canZoom() && <fieldset class="look-choice">
        <legend>Size</legend>
        <div class="look-segments">
          {ZOOMS.map((size) => (
            <label key={size}>
              <input type="radio" name="look-size" checked={zoom.value === size} onChange={() => setZoom(size)} />
              <span>{`${Math.round(size * 100)}%`}</span>
            </label>
          ))}
        </div>
        <p class="setting-help">Text and controls together. Anywhere in the app, <kbd>Ctrl</kbd> and <kbd>+</kbd>, <kbd>-</kbd> or <kbd>0</kbd> does the same.</p>
        {zoomError.value && <p class="error" role="alert">{zoomError.value}</p>}
      </fieldset>}

      <fieldset class="look-choice">
        <legend>Accent</legend>
        <div class="look-segments">
          <label>
            <input type="radio" name="look-accent" checked={shown.accent === null} onChange={() => { setFromCustom(false); change({ accent: null }); }} />
            <span>Design's own</span>
          </label>
          {ACCENTS.map(([label, hex]) => (
            <label key={hex} class="look-accent" title={label}>
              <input type="radio" name="look-accent" checked={!custom && shown.accent === hex} aria-label={label}
                onChange={() => { setFromCustom(false); change({ accent: hex }); }} />
              <span class="look-dot" style={{ background: hex }} />
            </label>
          ))}
          <span class="look-custom">
            <label>
              <input type="radio" name="look-accent" checked={custom} onChange={() => pickCustom(customValue())} />
              <span>Custom</span>
            </label>
            <input type="color" class="look-picker" value={customValue()} aria-label="Custom accent colour"
              onInput={(event) => apply({ ...shown, accent: event.currentTarget.value })}
              onChange={(event) => pickCustom(event.currentTarget.value)}
              // A picker closed without a pick leaves the look, and the chip, as they were.
              onBlur={(event) => { apply(wanted.current ?? shown); event.currentTarget.value = customValue(); }}
              onKeyDown={(event) => { if (event.key === "Escape") { apply(wanted.current ?? shown); event.currentTarget.value = customValue(); } }} />
          </span>
        </div>
        {shades && <p class="setting-help look-shades">Text shows it as <i aria-hidden="true" style={{ background: shades["--accent-pick-l"] }} /> {shades["--accent-pick-l"]} in light and <i aria-hidden="true" style={{ background: shades["--accent-pick-d"] }} /> {shades["--accent-pick-d"]} in dark, so it reads; on a light page, buttons keep the colour you picked.</p>}
        <p class="setting-help">An accent that would be hard to read is darkened or lightened just enough to read. Yellows and reds can look like a warning or a failure.</p>
        {/* Always in the page, empty unless the colour is close to an alarm, so only the warning is read out. */}
        <p class="setting-help look-warn" aria-live="polite">
          {alarm && <><strong>Close to a warning colour:</strong>{` this is near ${name(shown.design)}'s ${alarm} colour, so buttons may look like things that need you.`}</>}
        </p>
      </fieldset>

      <details class="look-layout">
        <summary>Layout <span class="muted">{layout}</span></summary>
        <p class="setting-help">Each design sets these when you pick it. Change any of them here.</p>
        {radios("messages", MESSAGE_STYLES, "Your messages")}
        {radios("steps", STEP_STYLES, "Steps")}
        {radios("marks", MARK_STYLES, "Task marks")}
        {radios("density", DENSITIES, "Density")}
        <label class="look-check">
          <input type="checkbox" checked={shown.times} onChange={(event) => change({ times: event.currentTarget.checked })} />
          <span>Show each step's time in a gutter</span>
        </label>
        <p class="setting-help">A time shows only when it changes, as in a log.</p>
      </details>

      <div class="look-actions">
        <button type="button" onClick={() => change({ ...DEFAULT_APPEARANCE, mode: shown.mode }, "Quartermaster's look")}>Reset to Quartermaster's look</button>
        <span role="status" class="look-status">
          {undo && <>
            <span class="muted">{`Changed to ${undo.what}.`}</span>
            <button type="button" class="link" onClick={() => {
              change(undo.before);
              // The Undo button goes with the change it undid: keep the keyboard on the design it went back to.
              focusDesign();
            }}>Undo</button>
          </>}
          {!saving && justSaved && <span class="muted">Saved.</span>}
        </span>
        {saving && <span class="muted" aria-hidden="true">Saving…</span>}
      </div>
      <p class="setting-help">Reset keeps your light or dark choice.</p>
      {error && <p class="error" role="alert">{error} <button type="button" class="link" onClick={() => { const again = failed.current; failed.current = undefined; if (again) { change(again); focusDesign(); } }}>Try again</button></p>}
    </section>
  );
}

/** A few lines of a conversation in the look the page shows now, drawn with the conversation's own classes. */
function Preview({ times }: { times: boolean }) {
  const row = (time: string, node: ComponentChildren) => times
    ? <div class="timed"><time>{time}</time>{node}</div>
    : node;
  return (
    <div class="look-preview" aria-hidden="true">
      <div class="look-preview-rail"><span class="look-preview-new" /></div>
      <div class="look-preview-log">
        {row("10:42:07", <div class="item user"><pre>Run the checks and review the index</pre></div>)}
        {row("10:42:09", <div class="item tool card look-preview-step"><TaskMark n={1} /><span>Ran</span><code>bun test</code><span class="muted">background</span></div>)}
        {row("10:42:31", <div class="look-preview-reply">All 310 tests pass. <a>View details</a></div>)}
        <div class="look-preview-actions"><button type="button" class="primary" tabIndex={-1}>Steer</button><span class="look-preview-warn">Needs you</span></div>
      </div>
    </div>
  );
}

/** Puts the keyboard on the checked design once the page has drawn the change. */
function focusDesign() {
  requestAnimationFrame(() => document.querySelector<HTMLInputElement>('input[name="look-design"]:checked')?.focus());
}

/** Each design's warning hue, in degrees (ui/style.css --warn). */
const WARN_HUE: Record<Look["design"], number> = { classic: 34, watch: 52, book: 38, transit: 34, standard: 34 };

/** Whether a colour is a strong colour close to a design's warning hue, or a red close to failure. */
function nearAlarm(hex: string, design: Look["design"]): "warning" | "failure" | undefined {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as [number, number, number];
  const max = Math.max(r, g, b), min = Math.min(r, g, b), chroma = max - min;
  if (chroma < 0.45) return undefined;
  const hue = max === r ? (60 * ((g - b) / chroma) + 360) % 360 : max === g ? 60 * ((b - r) / chroma) + 120 : 60 * ((r - g) / chroma) + 240;
  if (Math.abs(hue - WARN_HUE[design]) <= 10) return "warning";
  if (hue >= 345 || hue <= 15) return "failure";
  return undefined;
}
