/**
 * The drawer beside the conversation: whether it is open, and which of its
 * tabs (Usage, Changes, Checks, Inspector, Handoff, Workers, Proposals) it shows. It shows the current
 * session (`currentSessionId` in route.ts). Kept in the page's local storage,
 * so it stays as the developer left it.
 */
import { effect, signal } from "@preact/signals";

export const DRAWER_TABS = [
  ["browser", "Browser"],
  ["terminal", "Terminal"],
  ["usage", "Usage"],
  // The session's file changes, and restoring them (milestone eight, ticket 06).
  ["changes", "Changes"],
  // Each check's verdict, command, output and baseline (milestone nine, ticket 05).
  ["checks", "Checks"],
  ["inspector", "Inspector"],
  ["handoff", "Handoff"],
  // The Combined view of a `delegate` call's workers: their diffs, verdicts and costs, Accept and Discard (milestone ten, ticket 06).
  ["workers", "Workers"],
  // Across sessions, not of the current one (ticket 10): shown with no session open too.
  ["proposals", "Proposals"],
] as const;

export type DrawerTab = (typeof DRAWER_TABS)[number][0];

function stored(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function store(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // A page without storage simply forgets.
  }
}

const savedTab = stored("qm.drawer.tab");

export const drawerOpen = signal(stored("qm.drawer.open") === "true");
export const drawerTab = signal<DrawerTab>(DRAWER_TABS.some(([key]) => key === savedTab) ? (savedTab as DrawerTab) : "usage");

effect(() => store("qm.drawer.open", String(drawerOpen.value)));
effect(() => store("qm.drawer.tab", drawerTab.value));

/**
 * A turn to show when the drawer next opens Changes or the Inspector (#110): a check's evidence. Changes
 * marks the turn and, with `restore`, opens its restore preview; the Inspector opens the turn's requests.
 * Taken once by the panel it is for, so going back to the tab later shows it as usual.
 */
export type DrawerFocus = { tab: "changes" | "inspector"; turn: number; restore?: true };

const drawerFocus = signal<DrawerFocus | undefined>(undefined);

/** Open the drawer at `focus.tab`, showing `focus.turn`. */
export function showTurn(focus: DrawerFocus): void {
  drawerFocus.value = focus;
  drawerTab.value = focus.tab;
  drawerOpen.value = true;
}

/** The turn to show for `tab`, if one was asked for; taken, so it is shown once. */
export function takeFocus(tab: DrawerFocus["tab"]): DrawerFocus | undefined {
  const focus = drawerFocus.peek();
  if (focus?.tab !== tab) return undefined;
  drawerFocus.value = undefined;
  return focus;
}

/** The tab the drawer shows: the one picked, or Proposals, the only one that needs no session, when none is shown. */
export function shownTab(picked: DrawerTab, session: string | undefined): DrawerTab {
  return session === undefined && picked !== "browser" ? "proposals" : picked;
}
