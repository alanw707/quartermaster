/**
 * The suggestions view: advice drawn by fixed rules from the most recent
 * sessions, each with its figures and links to the sessions it came from.
 * Every figure and sentence comes from the core (`/api/suggestions`); the
 * view only lays them out and changes nothing.
 */
import { useState } from "preact/hooks";
import { api } from "../api.ts";
import { messageOf } from "../format.ts";
import { SessionLink, useLoad } from "../components/common.tsx";
import { EvalRuns } from "./eval-runs.tsx";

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
            <SessionLink id={id} />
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
  // Applied on Enter, or when the number is changed and left; a number already shown is not asked for again.
  const show = () => {
    if (recent === undefined) return;
    void fetchSuggestions(`?recent=${encodeURIComponent(recentValue)}`).then((next) => {
      setLater(next);
      if ("body" in next) setRecent(undefined);
    });
  };
  const found = "body" in shown ? shown.body.sessions.length : undefined;
  return (
    <>
      <h2>Suggestions</h2>
      <p>Review ways to reduce context use and cost across recent sessions.</p>
      <p class="facts">Suggestions are read-only. To approve changes to memory or files, open Details and choose Proposals.</p>
      <form
        class="suggestions-recent"
        onSubmit={(event) => {
          event.preventDefault();
          show();
        }}
      >
        {"Looking at the last "}
        <input
          id="suggestions-recent"
          aria-label="Recent sessions"
          type="number"
          min="1"
          step="1"
          value={recentValue}
          onInput={(event) => setRecent(event.currentTarget.value)}
          onChange={show}
        />
        {" sessions"}
        {found !== undefined && recent === undefined && found < Number(recentValue) && <span class="muted">{` (${found} found)`}</span>}
        {"."}
      </form>
      <div id="suggestions">
        {"error" in shown ? (
          <p class="error" role="alert">
            {shown.error}
          </p>
        ) : (
          <Suggestions body={shown.body} />
        )}
      </div>
      <EvalRuns />
    </>
  );
}

function Suggestions({ body }: { body: any }) {
  return (
    <>
      {body.skipped.map((s: any) => (
        <p class="notice">{`Skipped a conversation. ${s.reason}`}</p>
      ))}
      {body.suggestions.length === 0 ? (
        <>
          <p role="status">{body.message}</p>
          {/* What was checked, so that nothing found means something. */}
          {body.rules?.length > 0 && (
            <details class="rules-checked"><summary>What was checked</summary>
              <ul>
                {body.rules.map((r: any) => (
                  <li data-rule={r.rule}>{r.checks}</li>
                ))}
              </ul>
            </details>
          )}
        </>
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
