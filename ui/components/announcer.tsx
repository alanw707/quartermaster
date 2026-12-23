import { announcements } from "../state/announce.ts";

/** The live regions `announce` speaks through: always in the page, as one added with its words may go unread. */
export function Announcer() {
  const said = (urgent: boolean) => announcements.value.filter((each) => each.urgent === urgent).map((each) => <p key={each.id}>{each.text}</p>);
  return (
    <div class="announcer">
      <div aria-live="polite" aria-relevant="additions">{said(false)}</div>
      <div aria-live="assertive" aria-relevant="additions">{said(true)}</div>
    </div>
  );
}
