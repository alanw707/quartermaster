import { useState } from "preact/hooks";
import { openSessions } from "../state/sessions.ts";
import { messageOf } from "../format.ts";

export function RefreshSkills({ reload }: { reload: () => void }) {
  const [refreshing, setRefreshing] = useState(false);
  const [notice, setNotice] = useState("");
  async function refresh() {
    setRefreshing(true);
    setNotice("");
    const sessions = [...openSessions.peek().values()].filter(s => s.running && !s.start?.chatOnly);
    const idle = sessions.filter(s => !s.busy.peek());
    const results = await Promise.allSettled(idle.map(s => s.refreshSkills()));
    const failures = results.filter(r => r.status === "rejected");
    const busy = sessions.length - idle.length;
    setNotice([`Idle chats updated: ${idle.length - failures.length}.`,
      busy ? `${busy} busy. Refresh again when they finish.` : "",
      ...failures.map(r => messageOf(r.reason))].filter(Boolean).join(" "));
    setRefreshing(false);
    reload();
  }
  return <>
    <button id="refresh-skills" type="button" class="small" disabled={refreshing} onClick={refresh}>Refresh skills</button>
    <p class="facts">Refresh updates this list, slash commands and the model’s skill catalog in all open idle chats. Use <code>/refresh-skills</code> for one chat.</p>
    {notice && <p role="status">{notice}</p>}
  </>;
}
