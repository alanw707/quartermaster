import { useLayoutEffect, useRef, useState } from "preact/hooks";
/** The page's layout, and its views, one per route (state/route.ts). */
import { Announcer } from "./components/announcer.tsx";
import { expanded, collapsed, setCollapsed, paneStyle, SidebarToggle, Splitter } from "./components/panes.tsx";
import { Studio } from "./components/studio.tsx";
import { Drawer } from "./components/drawer.tsx";
import { Sidebar, SidebarDialogs } from "./components/sidebar.tsx";
import { updateShows } from "./components/update-banner.tsx";
import { TabBar } from "./components/tabs.tsx";
import { drawerOpen } from "./state/drawer.ts";
import { openSessions } from "./state/sessions.ts";
import { go, route, type Route } from "./state/route.ts";
import { SETTINGS_SECTIONS, settingsSection } from "./state/settings.ts";
import { BotsView } from "./views/bots.tsx";
import { LiveView } from "./views/live.tsx";
import { NewSessionView } from "./views/new-session.tsx";
import { SessionView } from "./views/session.tsx";
import { SessionsView } from "./views/sessions.tsx";
import { ProblemText } from "./components/login-link.tsx";
import { lazy } from "./lazy.tsx";

// Views most visits never open are loaded on demand, each its own chunk (lazy.tsx).
const UsageView = lazy(() => import("./views/usage.tsx").then(m => m.UsageView));
const InspectorScreen = lazy(() => import("./views/inspector.tsx").then(m => m.InspectorScreen));
const RepriceView = lazy(() => import("./views/reprice.tsx").then(m => m.RepriceView));
const ProjectsView = lazy(() => import("./views/projects.tsx").then(m => m.ProjectsView));
const MaintenanceView = lazy(() => import("./views/projects.tsx").then(m => m.MaintenanceView));
const SettingsView = lazy(() => import("./views/settings.tsx").then(m => m.SettingsView));
const SuggestionsView = lazy(() => import("./views/suggestions.tsx").then(m => m.SuggestionsView));
const ProvidersView = lazy(() => import("./views/providers.tsx").then(m => m.ProvidersView));

const CommandCenter = lazy(() => import("./views/command-center.tsx").then(m => m.CommandCenter));

const appPages = {center: "Command center", sessions: "Sessions", new: "New session", bots: "Bots", projects: "Projects", maintenance: "Storage & maintenance", settings: "Settings"} as const;

function PageLinks({ pages }: { pages: typeof appPages }) {
  return <>{Object.entries(pages).map(([key, label]) => {
    const view = key as keyof typeof appPages;
    return (
    <a key={view} href="#" aria-current={route.value.route.view === view ? "page" : undefined}
      onClick={event => {
        event.preventDefault();
        event.currentTarget.closest<HTMLElement>("[popover]")?.hidePopover();
        go({ view });
      }}>{label}</a>
    );
  })}</>;
}

/** Everything there is to set, in one list: the Settings sections, then the two pages with views of their own. */
function SettingsNav({ view }: { view: "settings" | "providers" | "suggestions" }) {
  const pages = { providers: "Providers", suggestions: "Suggestions" } as const;
  return (
    <nav class="settings-pages" aria-label="Settings pages">
      <div class="settings-sections" role="group" aria-label="Settings sections">
        {SETTINGS_SECTIONS.map(({ id, label }) => (
          <button key={id} type="button" aria-pressed={view === "settings" && id === settingsSection.value} onClick={() => {
            settingsSection.value = id;
            if (view !== "settings") go({ view: "settings" });
          }}>{label}</button>
        ))}
      </div>
      {(["providers", "suggestions"] as const).map(page => (
        <a key={page} href="#" aria-current={view === page ? "page" : undefined} onClick={event => { event.preventDefault(); go({ view: page }); }}>{pages[page]}</a>
      ))}
    </nav>
  );
}

function AppMenu() {
  return <>
    <button type="button" class="app-menu-trigger" popovertarget="app-menu" aria-label="App menu" title="App menu">
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" aria-hidden="true">
        <circle cx="12" cy="12" r="3" />
        <path d="M10 2h4l.6 2.3 1.7.7 2.1-1.2 2.8 2.8L20 8.7l.7 1.7L23 11v3l-2.3.6-.7 1.7 1.2 2.1-2.8 2.8-2.1-1.2-1.7.7L14 23h-4l-.6-2.3-1.7-.7-2.1 1.2-2.8-2.8L4 16.3l-.7-1.7L1 14v-3l2.3-.6L4 8.7 2.8 6.6l2.8-2.8L7.7 5l1.7-.7Z" />
      </svg>
    </button>
    <nav id="app-menu" popover="auto" aria-label="App menu"><PageLinks pages={appPages} /></nav>
  </>;
}

/**
 * The page's first stop (#111): past the sidebar, the tabs and the session's actions, to the message
 * when a running session's composer is shown, else to the view. Hidden until it has the focus.
 * While #main is inert (the Tools panel over the chat, the drawer maximised, the compact sessions list
 * open), it is inert too: it would lead nowhere, and it must not be a stop outside what holds the focus.
 */
function SkipLink({ message }: { message: boolean }) {
  const [blocked, setBlocked] = useState(false);
  useLayoutEffect(() => {
    const main = document.getElementById("main")!;
    const sync = () => setBlocked(main.inert);
    sync();
    // Panes set `inert` on #main themselves (drawer.tsx, the compact nav below); the attribute reflects it.
    const watch = new MutationObserver(sync);
    watch.observe(main, { attributes: true, attributeFilter: ["inert"] });
    return () => watch.disconnect();
  }, []);
  return <a class="skip-link" href="#view" inert={blocked} onClick={event => {
    event.preventDefault();
    const message = document.querySelector<HTMLElement>("#field-message");
    if (message) return message.focus();
    // The view takes the focus only for this jump, so a click in it still leaves the focus where it was.
    const view = document.getElementById("view")!;
    view.tabIndex = -1;
    view.addEventListener("blur", () => view.removeAttribute("tabindex"), { once: true });
    view.focus();
  }}>{message ? "Skip to message" : "Skip to main content"}</a>;
}

function View({ route }: { route: Route }) {
  switch (route.view) {
    case "center": return <CommandCenter />;
    case "bots": return <BotsView />;
    case "projects": return <ProjectsView />;
    case "maintenance": return <MaintenanceView />;
    case "sessions":
      return <SessionsView />;
    case "session":
      return <SessionView id={route.id} />;
    case "live":
      return <LiveView id={route.id} />;
    case "new":
      return <NewSessionView />;
    case "reprice":
      return <RepriceView id={route.id} />;
    case "context":
      return <UsageView id={route.id} />;
    case "inspector":
      return <InspectorScreen id={route.id} n={route.n} />;
    case "providers":
      return <ProvidersView provider={route.provider} />;
    case "suggestions":
      return <SuggestionsView />;
    case "settings":
      return <SettingsView />;
    case "error":
      return (
        <p class="error" role="alert">
          <ProblemText message={route.message} />
        </p>
      );
    case "none":
      return null;
  }
}

/**
 * The three panes: the sessions sidebar, the middle pane (the open sessions'
 * tabs over the current view), and the drawer when it is open.
 */
export function App() {
  const sizes = paneStyle();
  useLayoutEffect(() => {
    const root = document.getElementById("app")!;
    for (const [key, value] of Object.entries(sizes)) root.style.setProperty(key, value);
    root.classList.toggle("nav-hidden", collapsed.value);
  }, [sizes["--sidebar-size"], sizes["--drawer-size"], collapsed.value]);
  const { seq, route: current } = route.value;
  const back = current.view === "session" && current.backToJob;
  useLayoutEffect(() => {
    if (!back) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing || event.defaultPrevented || drawerOpen.peek() ||
          document.querySelector("dialog[open], :popover-open, input:focus, textarea:focus")) return;
      event.preventDefault();
      go({ view: "center", ...back });
    };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [back]);
  const [nav, setNav] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => { setNav(false); }, [seq]);
  // A tool opened from the compact sidebar's search shows beside the conversation, not under the list.
  useLayoutEffect(() => { if (drawerOpen.value) setNav(false); }, [drawerOpen.value]);
  useLayoutEffect(() => {
    const compact = matchMedia("(max-width: 60rem)");
    // A queued media-query change may arrive after Ctrl+K opened the compact sidebar.
    const resize = () => { if (!compact.matches) setNav(false); };
    const find = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "k" ||
          event.altKey || event.shiftKey || event.isComposing || document.querySelector("dialog[open]")) return;
      event.preventDefault();
      if (route.peek().route.view === "center") go({ view: "sessions" });
      expanded.value = false;
      if (compact.matches) { drawerOpen.value = false; setNav(true); }
      else setCollapsed(false);
      const take = () => {
        const input = document.querySelector<HTMLInputElement>("#find-session");
        if (!input || document.activeElement === input) return;
        input.focus();
        input.select();
      };
      // At once when the search is on screen, or after the render that shows it: a letter typed right
      // after the shortcut belongs to the search. The frame is a last resort, and never reselects.
      take();
      queueMicrotask(take);
      requestAnimationFrame(take);
    };
    compact.addEventListener("change", resize);
    document.addEventListener("keydown", find);
    return () => {
      compact.removeEventListener("change", resize);
      document.removeEventListener("keydown", find);
    };
  }, []);
  useLayoutEffect(() => {
    if (!nav) return;
    const main = document.getElementById("main")!;
    const drawer = document.getElementById("drawer");
    main.inert = true;
    if (drawer) drawer.inert = true;
    const close = (e: KeyboardEvent) => {
      if (e.isComposing || document.querySelector("dialog[open], #sidebar :popover-open")) return;
      if (e.target instanceof HTMLInputElement && e.target.value) return;
      if (e.key === "Escape") { e.stopPropagation(); main.inert = false; setNav(false); trigger.current?.focus(); } };
    document.addEventListener("keydown", close, true);
    document.querySelector<HTMLElement>("#sidebar a")?.focus();
    return () => { main.inert = false; if (drawer) drawer.inert = false; document.removeEventListener("keydown", close, true); };
  }, [nav]);
  return (
    <>
      <SkipLink message={current.view === "live" && !!openSessions.value.get(current.id)?.running} />
      {nav && <button type="button" class="nav-shade" aria-label="Close navigation" onClick={() => { setNav(false); requestAnimationFrame(() => trigger.current?.focus()); }} />}
      {(nav || !collapsed.value) && <Sidebar />}
      <SidebarDialogs />
      {!collapsed.value && <Splitter side="left" />}
      <main id="main">
        <h1 class="page-heading">Quartermaster</h1>
        <div class="window-bar">
          <button type="button" ref={trigger} class={updateShows() ? "nav-trigger has-update" : "nav-trigger"} aria-label="Sessions and settings" aria-description={updateShows() ? "An update notice is inside" : undefined} aria-controls="sidebar" aria-expanded={nav} onClick={() => setNav(!nav)}>
            <svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true"><path d="M2 4h16M2 10h16M2 16h16" stroke="currentColor" stroke-width="1.6" /></svg>
          </button>
          {collapsed.value && <SidebarToggle />}
          {back && <button type="button" onClick={() => go({ view: "center", ...back })}>← Back to job</button>}
          <TabBar />
          <AppMenu />
        </div>
        <div id="view">
          {/* Keyed by the navigation, so every `go()` mounts its view afresh. */}
          {current.view === "settings" || current.view === "providers" || current.view === "suggestions"
            ? <div class="settings-shell"><SettingsNav view={current.view} /><div class="settings-body"><View key={seq} route={current} /></div></div>
            : <View key={seq} route={current} />}
        </div>
      </main>
      {current.view !== "center" && drawerOpen.value && <><Splitter side="right" /><Drawer /></>}
      <Studio />
      <Announcer />
    </>
  );
}
