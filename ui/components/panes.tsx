import { updateShows } from "./update-banner.tsx";
import { signal } from "@preact/signals";
import { useRef } from "preact/hooks";
import { drawerOpen } from "../state/drawer.ts";

function preference(key: string, fallback: number) {
  try { return Number(localStorage.getItem(key)) || fallback; } catch { return fallback; }
}
function save(key: string, value: number) {
  try { localStorage.setItem(key, String(value)); } catch { /* Private profile */ }
}
const composerKey = "qm.composer.lines";
const clampLines = (lines: number) => Math.max(1, Math.min(8, Math.round(lines)));
export const composerLines = signal(clampLines(preference(composerKey, 1)));

/** Set the minimum height in lines. Wrapped drafts can still grow past it. */
export function ComposerGrip() {
  const start = useRef({ y: 0, lines: 1, step: 24 });
  function resize(lines: number) {
    const next = clampLines(lines);
    if (next === composerLines.value) return;
    composerLines.value = next;
    save(composerKey, next);
  }
  return <div class="composer-grip" role="separator" aria-orientation="horizontal" tabIndex={0}
    aria-label="Resize composer" aria-controls="field-message" title="Drag to resize · Double-click to reset"
    aria-valuemin={1} aria-valuemax={8} aria-valuenow={composerLines.value}
    aria-valuetext={composerLines.value === 1 ? "One line minimum" : composerLines.value + " lines minimum"}
    onPointerDown={e => {
      if (e.button !== 0) return;
      const box = e.currentTarget.parentElement!.querySelector("textarea")!;
      start.current = { y: e.clientY, lines: composerLines.value, step: parseFloat(getComputedStyle(box).lineHeight) || 24 };
      e.currentTarget.setPointerCapture(e.pointerId);
    }}
    onPointerMove={e => {
      if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
      resize(start.current.lines + (start.current.y - e.clientY) / start.current.step);
    }}
    onDblClick={() => resize(1)}
    onKeyDown={e => {
      if (e.key === "ArrowUp") resize(composerLines.value + 1);
      else if (e.key === "ArrowDown") resize(composerLines.value - 1);
      else if (e.key === "Home" || e.key === "Enter") resize(1);
      else if (e.key === "End") resize(8);
      else return;
      e.preventDefault();
    }}/>;
}

export const collapsed = signal(preference("qm.nav.hidden", 0) === 1);
export const expanded = signal(false);
const left = signal(preference("qm.nav.width", 290));
const right = signal(preference("qm.tools.width", 0));
const viewport = signal(innerWidth);
window.addEventListener("resize", () => { viewport.value = innerWidth; });
export function setCollapsed(value: boolean) {
  collapsed.value = value;
  save("qm.nav.hidden", Number(value));
}
function widths(center = false) {
  const width = viewport.value;
  const leftMax = Math.max(224, Math.min(560, width - (drawerOpen.value ? 720 : 400)));
  const nav = center || collapsed.value ? 0 : Math.max(224, Math.min(leftMax, left.value));
  const rightMax = Math.max(320, width - nav - 400);
  const tools = Math.min(rightMax, Math.max(320, right.value || Math.min(640, Math.round(width * .4))));
  return {nav, leftMax, tools, rightMax};
}
export const centerWidth = () => widths(true).tools;
export function Splitter({side, center = false}: {side: "left" | "right"; center?: boolean}) {
  const isLeft = side === "left";
  const {nav, leftMax, tools, rightMax} = widths(center);
  const width = isLeft ? nav : tools;
  const min = isLeft ? 224 : 320, max = isLeft ? leftMax : rightMax;
  const start = useRef(0);
    const resize = (value: number) => {
    const next = value === 0 ? 0 : Math.round(Math.max(min, Math.min(max, value)));
    (isLeft ? left : right).value = next;
    save(isLeft ? "qm.nav.width" : "qm.tools.width", next);
  };
  const panel = center ? "workspace" : isLeft ? "sidebar" : "drawer";
  const reset = () => resize(isLeft ? 290 : 0);
  return <div role="separator" aria-orientation="vertical" aria-controls={panel}
    aria-label={isLeft ? "Resize sessions" : "Resize tools"} aria-valuenow={width} aria-valuemin={min} aria-valuemax={max}
    aria-valuetext={width + " pixels"} tabIndex={0} class={"pane-grip " + side}
    style={{ ["--" + panel + "-size"]: width + "px" }}
    title="Drag or use ← → to resize · Shift for larger steps · Double-click or Enter to reset" aria-keyshortcuts="ArrowLeft ArrowRight Home End Enter" onDblClick={reset}
    onPointerDown={e => {
      if (e.button !== 0) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      start.current = width - e.clientX * (isLeft ? 1 : -1);
      document.body.classList.add("sizing");
    }}
    onPointerMove={e => {
      if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
      const raw = start.current + e.clientX * (isLeft ? 1 : -1);
      if (isLeft && raw < 120) { setCollapsed(true); document.body.classList.remove("sizing"); return; }
      resize(Math.max(1, raw));
    }}
    onLostPointerCapture={() => document.body.classList.remove("sizing")}
    onKeyDown={e => {
      if (e.key === "ArrowRight" || e.key === "ArrowLeft") resize(width + ((e.key === "ArrowRight") === isLeft ? 1 : -1) * (e.shiftKey ? 64 : 16));
      else if (e.key === "Home") resize(min);
      else if (e.key === "End") resize(max);
      else if (e.key === "Enter") reset();
      else return;
      e.preventDefault();
    }}/>;
}
export function paneStyle() {
  const {nav,tools} = widths();
  return {"--sidebar-size": nav + "px", "--drawer-size": tools + "px"};
}
export function SidebarToggle() {
  const hidden = collapsed.value;
  return <button type="button" class={hidden && updateShows() ? "sidebar-toggle has-update" : "sidebar-toggle"} aria-description={hidden && updateShows() ? "An update notice is inside" : undefined} aria-expanded={!hidden} aria-controls="sidebar"
    aria-label={hidden ? "Expand sessions" : "Collapse sessions"} title={hidden ? "Expand sessions" : "Collapse sessions"}
    onClick={() => {
      setCollapsed(!hidden);
      requestAnimationFrame(() => document.querySelector<HTMLElement>(".sidebar-toggle")?.focus());
    }}>
    <svg width="22" height="22" aria-hidden="true" viewBox="0 0 20 20" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" fill="none">
      <path d={hidden ? "m8 5 5 5-5 5" : "m12 5-5 5 5 5"}/>
    </svg>
  </button>;
}
