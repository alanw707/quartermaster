/**
 * The drawer beside the conversation: whether it is open, and which of its
 * tabs (Cost, Context, Inspector, Handoff, Proposals) it shows. It shows the current
 * session (`currentSessionId` in route.ts). Kept in the page's local storage,
 * so it stays as the developer left it.
 */
import { effect, signal } from "@preact/signals";

export const DRAWER_TABS = [
  ["cost", "Cost"],
  ["context", "Context"],
  ["inspector", "Inspector"],
  ["handoff", "Handoff"],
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
export const drawerTab = signal<DrawerTab>(DRAWER_TABS.some(([key]) => key === savedTab) ? (savedTab as DrawerTab) : "cost");

effect(() => store("qm.drawer.open", String(drawerOpen.value)));
effect(() => store("qm.drawer.tab", drawerTab.value));
