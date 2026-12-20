import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { accentInk, accentShades, appearanceAttributes, contrast, appearanceAttributeText, DEFAULT_APPEARANCE } from "../src/appearance.ts";
import { sandbox, serve, type Sandbox, type Served } from "./harness.ts";

test("today's look stamps nothing on the page", () => {
  expect(appearanceAttributes(DEFAULT_APPEARANCE)).toEqual({});
  expect(appearanceAttributeText(DEFAULT_APPEARANCE)).toBe("");
});

test("each choice that differs from today's look becomes one attribute, the accent its shades", () => {
  const attrs = appearanceAttributes({ design: "watch", mode: "dark", accent: "#a9761c", density: "compact", times: true, messages: "line", steps: "cards", marks: "cues" });
  expect(attrs).toEqual({
    "data-design": "watch", "data-mode": "dark", "data-density": "compact", "data-times": "",
    "data-messages": "line", "data-steps": "cards", "data-marks": "cues", "data-accent": "",
    style: Object.entries(accentShades("#a9761c")).map(([k, v]) => `${k}:${v}`).join(";"),
  });
});

test("a value that is not a checked colour never reaches the page's markup", () => {
  const sneaky = { ...DEFAULT_APPEARANCE, accent: '#fff" onload="x' } as never;
  expect(appearanceAttributeText(sneaky)).toBe("");
});

test("accent ink contrasts with the accent", () => {
  expect(accentInk("#ffffff")).toBe("#111111");
  expect(accentInk("#000000")).toBe("#ffffff");
  expect(accentInk("#f5d000")).toBe("#111111"); // a bright yellow takes dark text
  expect(accentInk("#14213d")).toBe("#ffffff"); // a navy takes light text
});

test("any picked accent reads as text on every page and carries readable text, in both modes", () => {
  // Every page and surface accent text sits on, light and dark, in every design.
  const pages = { l: ["#ffffff", "#f2f0ea", "#e9e6dd", "#e6e2d6", "#e7eae3"], d: ["#0f0f11", "#15171a", "#1a1a19", "#232327", "#2a2926", "#1d2a40"] };
  for (let h = 0; h < 360; h += 15) for (const [s, l] of [[0.9, 0.5], [0.75, 0.8], [0.6, 0.25], [0, 0.5]] as const) {
    const pick = hsl(h, s, l), shades = accentShades(pick);
    for (const m of ["l", "d"] as const) {
      const accent = shades[`--accent-pick-${m}`]!, ink = shades[`--accent-pick-ink-${m}`]!, hover = shades[`--accent-pick-hover-${m}`]!;
      for (const p of pages[m]) {
        expect(contrast(accent, p)).toBeGreaterThanOrEqual(4.5);
        expect(contrast(accent, blend(accent, p, 0.14))).toBeGreaterThanOrEqual(4.5); // on --accent-soft
      }
      expect(contrast(ink, accent)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(ink, hover)).toBeGreaterThanOrEqual(4.5);
    }
  }
  // A light page's buttons are filled with the pick itself, with ink that reads on it and on its hover.
  // Every colour of a grid, and the ones that once failed: the fill's ink reads at rest and on hover, and the hover shows.
  const steps = ["00", "33", "66", "99", "cc", "ff"];
  const grid = steps.flatMap((r) => steps.flatMap((g) => steps.map((b) => `#${r}${g}${b}`)));
  for (const pick of [...grid, "#ff0000", "#c30fff", "#0078e1", "#008787", "#f5d000", "#a9761c", "#111111", "#fff3b0"]) {
    const s = accentShades(pick);
    const fill = s["--accent-pick-fill"]!, ink = s["--accent-pick-fill-ink"]!, hover = s["--accent-pick-fill-hover"]!;
    expect(contrast(ink, fill)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(ink, hover)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(fill, hover)).toBeGreaterThanOrEqual(1.15);
    expect(contrast(s["--accent-pick-ink-l"]!, s["--accent-pick-hover-l"]!)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(s["--accent-pick-ink-d"]!, s["--accent-pick-hover-d"]!)).toBeGreaterThanOrEqual(4.5);
  }
  // A pick its ink already reads on is the fill as it is.
  for (const pick of ["#f5d000", "#a9761c", "#14213d", "#7fffd4", "#ffffff", "#ffff00", "#000000", "#fff3b0"]) {
    const s = accentShades(pick);
    expect(s["--accent-pick-fill"]).toBe(pick);
    expect(contrast(s["--accent-pick-fill-ink"]!, pick)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(s["--accent-pick-fill-ink"]!, s["--accent-pick-fill-hover"]!)).toBeGreaterThanOrEqual(4.5);
  }
  // A pick that already reads is used as it is.
  expect(accentShades("#1d3f8f")["--accent-pick-l"]).toBe("#1d3f8f");
});

/** `color-mix(in srgb, a t, b)`. */
function blend(a: string, b: string, t: number): string {
  const c = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const x = c(a), y = c(b);
  return "#" + x.map((v, i) => Math.round(v * t + y[i]! * (1 - t)).toString(16).padStart(2, "0")).join("");
}

function hsl(h: number, s: number, l: number): string {
  const f = (n: number) => { const k = (n + h / 30) % 12; return l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1)); };
  return "#" + [f(0), f(8), f(4)].map((v) => Math.round(v * 255).toString(16).padStart(2, "0")).join("");
}

let box: Sandbox;
let core: Served | undefined;
beforeEach(() => { box = sandbox(); });
afterEach(async () => { await core?.stop(); core = undefined; box.cleanup(); });

const userConfig = () => join(box.home, "config.json");
const send = (body: unknown) => core!.api("/api/config", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const page = async () => (await core!.api("/")).text();

test("a saved appearance is on the page's <html> at the next load, and only in the user's file", async () => {
  core = await serve(box);
  expect(await page()).toContain('<html lang="en">');
  expect((await send({ key: "desktop.appearance.design", layer: "user", value: "watch" })).status).toBe(200);
  expect((await send({ key: "desktop.appearance.accent", layer: "user", value: "#2f7d6b" })).status).toBe(200);
  const html = await page();
  expect(html).toContain('data-design="watch"');
  expect(html).toContain(`--accent-pick-l:${accentShades("#2f7d6b")["--accent-pick-l"]}`);
  expect(JSON.parse(readFileSync(userConfig(), "utf8"))).toEqual({ desktop: { appearance: { design: "watch", accent: "#2f7d6b" } } });

  expect((await send({ key: "desktop.appearance.design", layer: "project", cwd: box.work, value: "book" })).status).toBe(400);
  expect((await send({ key: "desktop.appearance.design", layer: "user", value: "neon" })).status).toBe(400);
  expect((await send({ key: "desktop.appearance.accent", layer: "user", value: "red" })).status).toBe(400);
}, 30_000);

test("several appearance keys are saved together: all of them, or none when one is wrong", async () => {
  core = await serve(box);
  const changes = (accent: string) => send({ layer: "user", changes: [
    { key: "desktop.appearance.design", value: "watch" }, { key: "desktop.appearance.times", value: true }, { key: "desktop.appearance.accent", value: accent },
  ] });
  const wrong = await changes("red");
  expect(wrong.status).toBe(400);
  expect(((await wrong.json()) as { key?: string }).key).toBe("desktop.appearance.accent");
  expect(existsSync(userConfig())).toBe(false);
  // A batch is a list, and never comes with a single key beside it.
  expect((await send({ layer: "user", changes: { key: "desktop.appearance.design", value: "watch" } })).status).toBe(400);
  expect((await send({ layer: "user", key: "desktop.appearance.mode", value: "light", changes: [] })).status).toBe(400);
  expect(existsSync(userConfig())).toBe(false);
  expect((await changes("#2f7d6b")).status).toBe(200);
  expect(JSON.parse(readFileSync(userConfig(), "utf8"))).toEqual({ desktop: { appearance: { design: "watch", times: true, accent: "#2f7d6b" } } });
}, 30_000);

test("a broken settings file keeps today's look instead of failing the page", async () => {
  mkdirSync(dirname(userConfig()), { recursive: true });
  writeFileSync(userConfig(), "{ not json");
  core = await serve(box);
  const response = await core.api("/");
  expect(response.status).toBe(200);
  expect(await response.text()).toContain('<html lang="en">');
  expect(existsSync(userConfig())).toBe(true);
}, 30_000);
