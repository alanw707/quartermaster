/**
 * The suggestions view: advice drawn by fixed rules from the most recent
 * sessions, each with its figures and links to the sessions it came from.
 * Every figure and sentence comes from the core (`/api/suggestions`); the
 * view only lays them out and changes nothing.
 */
import { useState } from "preact/hooks";
import { api } from "../api.ts";
import { messageOf } from "../format.ts";
import { go } from "../state/route.ts";
import { Link, useLoad } from "../components/common.tsx";

/** Ratios and shares are shown as percentages; whole numbers with separators; text as it is. */
function figureText(name: string, value: unknown): string {
  if (typeof value !== "number") return value === null ? "?" : String(value);
  if (/share|ratio/.test(name)) return `${+(value * 100).toFixed(1)}%`;
  return value.toLocaleString("en-US");
}

function SuggestionItem({ s }: { s: any }) {
  return (
    <li class="suggestion">
      <p>
        <strong>{s.rule.replaceAll("_", " ")}</strong>
        {": "}
        {s.advice}
      </p>
      <dl class="figures">
        {s.figures.map((f: any) => (
          <>
            <dt>{f.label}</dt>
            <dd>{figureText(f.name, f.value)}</dd>
          </>
        ))}
      </dl>
      {s.notice && (
        <p class="notice" role="note">
          {s.notice}
        </p>
      )}
      <p>
        {"From "}
        {s.sessionIds.map((id: string, i: number) => (
          <>
            {i > 0 && ", "}
            {/* A suggestion's sessions open in the past-session view. */}
            <Link action={() => go({ view: "session", id })}>{id}</Link>
          </>
        ))}
      </p>
    </li>
  );
}

type Shown = { body: any } | { error: string };

const fetchSuggestions = (query: string): Promise<Shown> =>
  api(`/api/suggestions${query}`).then(
    (body) => ({ body }),
    (error) => ({ error: messageOf(error) }),
  );

export function SuggestionsView() {
  const first = useLoad(() => fetchSuggestions(""));
  const [later, setLater] = useState<Shown>();
  const [recent, setRecent] = useState<string>();
  const shown = later ?? first;
  if (!shown) return null;
  // The field shows the number the core used, once it has answered; what was typed until then.
  const recentValue = recent ?? ("body" in shown ? String(shown.body.recent) : "");
  const show = () =>
    void fetchSuggestions(`?recent=${encodeURIComponent(recentValue)}`).then((next) => {
      setLater(next);
      if ("body" in next) setRecent(undefined);
    });
  return (
    <>
      <h2>Suggestions</h2>
      <p>Advice from fixed rules over your session records. Nothing is changed by it.</p>
      <p>
        <label for="suggestions-recent">Recent sessions</label>{" "}
        <input id="suggestions-recent" type="number" min="1" step="1" value={recentValue} onInput={(event) => setRecent(event.currentTarget.value)} />{" "}
        <button type="button" onClick={show}>
          Show
        </button>
      </p>
      <div id="suggestions">
        {"error" in shown ? (
          <p class="error" role="alert">
            {shown.error}
          </p>
        ) : (
          <Suggestions body={shown.body} />
        )}
      </div>
    </>
  );
}

function Suggestions({ body }: { body: any }) {
  return (
    <>
      <p class="facts">{`Over the ${body.sessions.length} most recent sessions (of up to ${body.recent}).`}</p>
      {body.skipped.map((s: any) => (
        <p class="notice">{`skipped ${s.id}: ${s.reason}`}</p>
      ))}
      {body.suggestions.length === 0 ? (
        <p role="status">{body.message}</p>
      ) : (
        <ul class="suggestions">
          {body.suggestions.map((s: any) => (
            <SuggestionItem s={s} />
          ))}
        </ul>
      )}
    </>
  );
}
