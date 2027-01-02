/**
 * What the sidebar's search (Ctrl+K) finds besides sessions: the app's pages, the Settings sections and
 * the tools beside the conversation, by their names and by the words people use for them.
 */
import { drawerOpen, drawerTab, DRAWER_TABS, type DrawerTab } from "./drawer.ts";
import { go } from "./route.ts";
import { SECTION_WORDS, SETTINGS_SECTIONS, settingsSearch, settingsSection } from "./settings.ts";
import { TOOL_WORDS } from "./tool-words.ts";

export type Place = { label: string; kind: "Page" | "Settings" | "Tool"; words: string; open: () => void };

/** Short enough to stay above the sessions it is shown with. */
const LIMIT = 6;

function openTool(tab: DrawerTab): void {
  drawerTab.value = tab;
  drawerOpen.value = true;
  requestAnimationFrame(() => document.querySelector<HTMLElement>("#drawer .drawer-tabs .current")?.focus());
}

const PLACES: Place[] = [
  { label: "New session", kind: "Page", words: "start chat create", open: () => go({ view: "new" }) },
  { label: "Sessions", kind: "Page", words: "history past records list", open: () => go({ view: "sessions" }) },
  { label: "Projects", kind: "Page", words: "stories backlog", open: () => go({ view: "projects" }) },
  { label: "Storage & maintenance", kind: "Page", words: "trash restore deleted disk space clean", open: () => go({ view: "maintenance" }) },
  { label: "Settings", kind: "Page", words: "preferences options configuration", open: () => { settingsSection.value = "general"; go({ view: "settings" }); } },
  { label: "Providers", kind: "Settings", words: "login log in sign in account api key anthropic openrouter opencode copilot codex chatgpt connect", open: () => go({ view: "providers" }) },
  { label: "Suggestions", kind: "Settings", words: "savings advice cheaper", open: () => go({ view: "suggestions" }) },
  ...SETTINGS_SECTIONS.flatMap(({ id, label }): Place[] => id === "general" ? [] : [
    { label, kind: "Settings", words: SECTION_WORDS[id], open: () => { settingsSection.value = id; go({ view: "settings" }); } },
  ]),
];

/** The places a search names, those whose name starts with it first. The session's own tools only with one shown. */
export function findPlaces(search: string, session: boolean): Place[] {
  const query = search.trim().toLowerCase();
  if (query.length < 2) return [];
  const terms = query.split(/\s+/);
  const tools = DRAWER_TABS.filter(([key]) => session || key === "browser" || key === "proposals")
    .map(([key, label]): Place => ({ label, kind: "Tool", words: TOOL_WORDS[key].description + " " + TOOL_WORDS[key].aliases, open: () => openTool(key) }));
  const named = (place: Place) => place.label.toLowerCase().startsWith(query) ? 0 : place.label.toLowerCase().includes(query) ? 1 : 2;
  return [...PLACES, ...tools]
    .filter(place => { const words = `${place.label} ${place.kind} ${place.words}`.toLowerCase(); return terms.every(term => words.includes(term)); })
    .sort((a, b) => named(a) - named(b))
    .slice(0, LIMIT);
}

/** Settings, searched for the same words. */
export function searchSettings(search: string): void {
  settingsSearch.value = search.trim();
  settingsSection.value = "general";
  go({ view: "settings" });
}
