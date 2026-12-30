import type { ComponentChildren } from "preact";
import { useState } from "preact/hooks";
import { conversationKey, isRunning, needsAttention, sidebar, type ListNode } from "../state/session-list.ts";

type Props = {
  folder: string;
  label: string;
  nodes: ListNode[];
  current?: string;
  searching: boolean;
  heading: (count: number) => ComponentChildren;
  row: (node: ListNode) => ComponentChildren;
};

function needsAnswer(node: ListNode): boolean {
  return needsAttention(node.session) || node.workers.some(needsAnswer);
}

export function ProjectSessions({ folder, label, nodes, current, searching, heading, row }: Props) {
  const key = `qm.folder.folded:${folder}`;
  const [folded, setFolded] = useState(() => {
    try { return localStorage.getItem(key) === "1"; } catch { return false; }
  });
  const [expanded, setExpanded] = useState(false);
  const pins = sidebar.value.pins;
  const keep = ({ session, workers }: ListNode): boolean => session.id === current || isRunning(session) ||
    !!session.live?.background || needsAttention(session) || pins.includes(conversationKey(session)) || workers.some(keep);
  // Keep an older row in place while its worker finishes under the pointer or keyboard.
  const [held, setHeld] = useState<Set<string>>();
  const recent = searching ? nodes : nodes.filter((node, index) => index < 3 || keep(node) || held?.has(node.session.id));
  const hold = () => setHeld(new Set(recent.map(node => node.session.id)));
  const more = nodes.length - recent.length;
  return <details class="folder" open={searching || !folded}
    onPointerEnter={hold} onPointerLeave={e => { if (!e.currentTarget.matches(":focus-within")) setHeld(undefined); }}
    onFocusIn={hold} onFocusOut={e => {
      if (!e.currentTarget.matches(":hover") && !(e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget))) setHeld(undefined);
    }} onToggle={event => {
    const closed = !event.currentTarget.open;
    if (searching || folded === closed) return;
    setFolded(closed);
    try {
      if (closed) localStorage.setItem(key, "1"); else localStorage.removeItem(key);
    } catch { /* Private profile: remember only while mounted. */ }
  }}>
    {heading(nodes.filter(needsAnswer).length)}
    <ul aria-label={`Sessions in ${label}`}>{(expanded ? nodes : recent).map(row)}</ul>
    {more > 0 && <button type="button" class="project-more" aria-expanded={expanded} aria-description={label}
      onClick={() => setExpanded(!expanded)}>{expanded ? "Show fewer" : `${more} more`}</button>}
  </details>;
}
