/** The page's views, one per route (state/route.ts). */
import { route, type Route } from "./state/route.ts";
import { ContextView } from "./views/context.tsx";
import { InspectorScreen } from "./views/inspector.tsx";
import { LiveView } from "./views/live.tsx";
import { NewSessionView } from "./views/new-session.tsx";
import { RepriceView } from "./views/reprice.tsx";
import { SessionView } from "./views/session.tsx";
import { SessionsView } from "./views/sessions.tsx";
import { SuggestionsView } from "./views/suggestions.tsx";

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
    case "suggestions":
      return <SuggestionsView />;
    case "error":
      return (
        <p class="error" role="alert">
          {route.message}
        </p>
      );
    case "none":
      return null;
  }
}

export function App() {
  const { seq, route: current } = route.value;
  // Keyed by the navigation, so every `go()` mounts its view afresh.
  return <View key={seq} route={current} />;
}
