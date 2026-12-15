import { useLayoutEffect, useRef, useState } from "preact/hooks";
/** The page's layout, and its views, one per route (state/route.ts). */
import { expanded, collapsed, setCollapsed, paneStyle, SidebarToggle, Splitter } from "./components/panes.tsx";
import { Studio } from "./components/studio.tsx";
import { Drawer } from "./components/drawer.tsx";
import { Sidebar } from "./components/sidebar.tsx";
import { TabBar } from "./components/tabs.tsx";
import { drawerOpen } from "./state/drawer.ts";
import { route, type Route } from "./state/route.ts";
import { UsageView } from "./views/usage.tsx";
import { InspectorScreen } from "./views/inspector.tsx";
import { LiveView } from "./views/live.tsx";
import { NewSessionView } from "./views/new-session.tsx";
import { RepriceView } from "./views/reprice.tsx";
import { SessionView } from "./views/session.tsx";
import { SessionsView } from "./views/sessions.tsx";
import { SettingsView } from "./views/settings.tsx";
import { SuggestionsView } from "./views/suggestions.tsx";
import { ProvidersView } from "./views/providers.tsx";
import { ProblemText } from "./components/login-link.tsx";

function View({ route }: { route: Route }) {
  switch (route.view) {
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
  const [nav, setNav] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => { setNav(false); }, [seq]);
  useLayoutEffect(() => {
    const compact = matchMedia("(max-width: 60rem)");
    // A queued media-query change may arrive after Ctrl+K opened the compact sidebar.
    const resize = () => { if (!compact.matches) setNav(false); };
    const find = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "k" ||
          event.altKey || event.shiftKey || event.isComposing || document.querySelector("dialog[open]")) return;
      event.preventDefault();
      expanded.value = false;
      if (compact.matches) { drawerOpen.value = false; setNav(true); }
      else setCollapsed(false);
      requestAnimationFrame(() => {
        const input = document.querySelector<HTMLInputElement>("#find-session");
        input?.focus();
        input?.select();
      });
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
      if (e.isComposing || document.querySelector("dialog[open]")) return;
      if (e.target instanceof HTMLInputElement && e.target.value) return;
      if (e.key === "Escape") { e.stopPropagation(); main.inert = false; setNav(false); trigger.current?.focus(); } };
    document.addEventListener("keydown", close, true);
    document.querySelector<HTMLElement>("#sidebar a")?.focus();
    return () => { main.inert = false; if (drawer) drawer.inert = false; document.removeEventListener("keydown", close, true); };
  }, [nav]);
  return (
    <>
      {nav && <button type="button" class="nav-shade" aria-label="Close navigation" onClick={() => { setNav(false); requestAnimationFrame(() => trigger.current?.focus()); }} />}
      {(nav || !collapsed.value) && <Sidebar />}
      {!collapsed.value && <Splitter side="left" />}
      <main id="main">
        <div class="window-bar">
          <button type="button" ref={trigger} class="nav-trigger" aria-label="Sessions and settings" aria-controls="sidebar" aria-expanded={nav} onClick={() => setNav(!nav)}>
            <svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true"><path d="M2 4h16M2 10h16M2 16h16" stroke="currentColor" stroke-width="1.6" /></svg>
          </button>
          {collapsed.value && <SidebarToggle />}
          <TabBar />
        </div>
        <div id="view">
          {/* Keyed by the navigation, so every `go()` mounts its view afresh. */}
          <View key={seq} route={current} />
        </div>
      </main>
      {drawerOpen.value && <><Splitter side="right" /><Drawer /></>}
      <Studio />
    </>
  );
}
