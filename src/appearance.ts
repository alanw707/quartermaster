/**
 * How the page looks: a design, light or dark, an accent, and the layout
 * choices of the conversation (#121). Kept in the user's settings under
 * `desktop.appearance`, so the desktop app and every browser show the same
 * look, and stamped on the page's `<html>` when it is served, so the page
 * opens in it with no flash.
 */

export const DESIGNS = ["classic", "watch", "book", "transit", "standard"] as const;
export const MODES = ["system", "light", "dark"] as const;
export const DENSITIES = ["comfortable", "compact"] as const;
export const MESSAGE_STYLES = ["bubble", "line"] as const;
export const STEP_STYLES = ["rows", "cards"] as const;
export const MARK_STYLES = ["none", "numbers", "cues", "dots"] as const;

export type Appearance = {
  design: (typeof DESIGNS)[number];
  mode: (typeof MODES)[number];
  /** A colour as #rrggbb in place of the design's own accent, or null for the design's. */
  accent: string | null;
  density: (typeof DENSITIES)[number];
  /** Each step's time in a gutter beside it. */
  times: boolean;
  messages: (typeof MESSAGE_STYLES)[number];
  steps: (typeof STEP_STYLES)[number];
  /** How a background command or worker is marked wherever it shows. */
  marks: (typeof MARK_STYLES)[number];
};

/** Today's look: nothing changes until the user picks something. */
export const DEFAULT_APPEARANCE: Appearance = {
  design: "classic", mode: "system", accent: null, density: "comfortable",
  times: false, messages: "bubble", steps: "rows", marks: "none",
};

/** The names the Settings screen shows for each choice. */
export const APPEARANCE_NAMES: Record<string, string> = {
  classic: "Quartermaster", watch: "The Watch Log", book: "The Prompt Book", transit: "Midnight Transit", standard: "Standard chat",
  system: "Match Windows", light: "Light", dark: "Dark",
  comfortable: "Comfortable", compact: "Compact",
  bubble: "Bubbles", line: "Bold lines",
  rows: "Plain rows", cards: "Bordered cards",
  none: "None", numbers: "Numbers (#1)", cues: "Labels (CUE 1)", dots: "Colour dots (● #1)",
};

const HEX = /^#[0-9a-f]{6}$/i;
const oneOf = (choices: readonly string[]) => (v: unknown) =>
  typeof v === "string" && choices.includes(v) ? undefined : `is not one of ${choices.join(", ")}`;

/** The checks `settings.ts` runs on each key, saying what is wrong as the end of a sentence. */
export const APPEARANCE_SCHEMA = {
  design: oneOf(DESIGNS),
  mode: oneOf(MODES),
  accent: (v: unknown) => (v === null || (typeof v === "string" && HEX.test(v)) ? undefined : "is not a colour such as \"#a9761c\", or null for the design's own"),
  density: oneOf(DENSITIES),
  times: (v: unknown) => (typeof v === "boolean" ? undefined : "is not true or false"),
  messages: oneOf(MESSAGE_STYLES),
  steps: oneOf(STEP_STYLES),
  marks: oneOf(MARK_STYLES),
};

/**
 * The text colour that reads on an accent: near-white or near-black,
 * whichever contrasts more with `hex` (#rrggbb).
 */
export function accentInk(hex: string): string {
  const lum = lumOf(hex);
  // WCAG contrast ratio against each ink; #111111's luminance is about 0.0056.
  const onWhite = 1.05 / (lum + 0.05);
  const onDark = (lum + 0.05) / (0.0056 + 0.05);
  return onDark > onWhite ? "#111111" : "#ffffff";
}

/** WCAG relative luminance of a colour given as 0–1 sRGB channels. */
function luminance(r: number, g: number, b: number): number {
  const lin = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

const channels = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as [number, number, number];
const toHex = (c: readonly number[]) => "#" + c.map((v) => Math.round(v * 255).toString(16).padStart(2, "0")).join("");
const lumOf = (hex: string) => luminance(...channels(hex));

/** The WCAG contrast ratio of two #rrggbb colours. */
export function contrast(a: string, b: string): number {
  const [hi, lo] = [lumOf(a), lumOf(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/** `hex` mixed `t` (0–1) of the way to `to`, in sRGB as `color-mix` does. */
function mix(hex: string, to: string, t: number): string {
  const a = channels(hex), b = channels(to);
  return toHex(a.map((v, i) => v + (b[i]! - v) * t));
}

/**
 * The darkest light surface and the lightest dark surface accent text sits on
 * in any design (Book's and Watch's surfaces), rounded the safe way:
 * an accent that reads on these reads everywhere it shows.
 */
const LIGHT_PAGE = "#e4e1d6", DARK_PAGE = "#2a2d36";

/**
 * `hex` darkened (on a light page) or lightened (on a dark one) just enough
 * to read as text at 4.5:1, on the page and on its own soft tint
 * (`--accent-soft`, 14% of it over the page), where selected items put it.
 */
function readableOn(hex: string, page: string): string {
  const toward = lumOf(page) > 0.5 ? "#000000" : "#ffffff";
  for (let t = 0; t <= 1; t += 0.05) {
    const c = mix(hex, toward, t);
    if (contrast(c, page) >= 4.6 && contrast(c, mix(page, c, 0.14)) >= 4.6) return c;
  }
  return toward;
}

/** One mode's accent: the colour, the text on it, and its hover, which moves away from the text so it stays readable. */
function shade(hex: string, page: string) {
  const accent = readableOn(hex, page);
  const ink = accentInk(accent);
  return { accent, ink, hover: hoverOf(accent, ink) };
}

/**
 * The custom properties for a picked accent: in each mode, the pick moved
 * only as far as it must to read as text on the page, the ink that reads on
 * it, and a hover. A pick that already reads is used as it is.
 *
 * Buttons are filled with the pick itself on a light page, so a pale yellow
 * stays a pale yellow, with the ink that reads on it; on a dark page they take
 * the dark shade, which shows against the page.
 */
export function accentShades(hex: string): Record<string, string> {
  const light = shade(hex, LIGHT_PAGE), dark = shade(hex, DARK_PAGE);
  const { fill, ink: fillInk } = fillOf(hex);
  return {
    "--accent-pick-l": light.accent, "--accent-pick-d": dark.accent,
    "--accent-pick-ink-l": light.ink, "--accent-pick-ink-d": dark.ink,
    "--accent-pick-hover-l": light.hover, "--accent-pick-hover-d": dark.hover,
    "--accent-pick-fill": fill, "--accent-pick-fill-ink": fillInk,
    "--accent-pick-fill-hover": hoverOf(fill, fillInk),
  };
}

/** Away from an ink: toward black for white ink, toward white for dark ink, so the ink only reads better. */
const awayFrom = (ink: string) => ink === "#ffffff" ? "#000000" : "#ffffff";

/**
 * A light page's button fill: the pick itself with the ink that reads on it.
 * A mid-tone pick that neither ink reads on at 4.5:1 is moved just far enough
 * away from its ink that it does.
 */
function fillOf(hex: string): { fill: string; ink: string } {
  const ink = accentInk(hex);
  for (let t = 0; t <= 1; t += 0.02) {
    const fill = mix(hex, awayFrom(ink), t);
    if (contrast(ink, fill) >= 4.6) return { fill, ink };
  }
  return { fill: awayFrom(ink), ink };
}

/**
 * A fill's hover, at least 1.15:1 from the fill so it shows, with the ink
 * still at 4.5:1: a step away from the ink if there is room, else (a fill at
 * white or black) a step toward it.
 */
function hoverOf(fill: string, ink: string): string {
  for (const t of [0.15, 0.25, 0.35, 0.5]) {
    const hover = mix(fill, awayFrom(ink), t);
    if (contrast(fill, hover) >= 1.16) return hover;
  }
  for (const t of [0.15, 0.2, 0.25, 0.3]) {
    const hover = mix(fill, ink, t);
    if (contrast(fill, hover) >= 1.16 && contrast(ink, hover) >= 4.6) return hover;
  }
  return mix(fill, awayFrom(ink), 0.5);
}

/**
 * The attributes the page's `<html>` carries for an appearance: one
 * `data-*` per choice that differs from today's look, and the accent as
 * custom properties. The page's own code sets the same ones when the user
 * changes a choice (ui/state/appearance.ts).
 */
export function appearanceAttributes(a: Appearance): Record<string, string> {
  const out: Record<string, string> = {};
  if (a.design !== "classic") out["data-design"] = a.design;
  if (a.mode !== "system") out["data-mode"] = a.mode;
  if (a.density !== "comfortable") out["data-density"] = a.density;
  if (a.times) out["data-times"] = "";
  if (a.messages !== "bubble") out["data-messages"] = a.messages;
  if (a.steps !== "rows") out["data-steps"] = a.steps;
  if (a.marks !== "none") out["data-marks"] = a.marks;
  if (a.accent && HEX.test(a.accent)) {
    out["data-accent"] = "";
    out.style = Object.entries(accentShades(a.accent)).map(([k, v]) => `${k}:${v}`).join(";");
  }
  return out;
}

/** `appearanceAttributes` as text to put after `<html`. Values are only choices and checked colours. */
export function appearanceAttributeText(a: Appearance): string {
  return Object.entries(appearanceAttributes(a)).map(([k, v]) => (v === "" ? ` ${k}` : ` ${k}="${v}"`)).join("");
}
