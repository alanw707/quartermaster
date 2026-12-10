/** The page's layout, and its views, one per route (state/route.ts). */
import { Drawer } from "./components/drawer.tsx";
import { Sidebar } from "./components/sidebar.tsx";
import { TabBar } from "./components/tabs.tsx";
import { drawerOpen } from "./state/drawer.ts";
import { route, type Route } from "./state/route.ts";
import { ContextView } from "./views/context.tsx";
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
      return <ContextView id={route.id} />;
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
  const { seq, route: current } = route.value;
  return (
    <>
      <Sidebar />
      <main id="main">
        <TabBar />
        <div id="view">
          {/* Keyed by the navigation, so every `go()` mounts its view afresh. */}
          <View key={seq} route={current} />
        </div>
      </main>
      {drawerOpen.value && <Drawer />}
    </>
  );
}
