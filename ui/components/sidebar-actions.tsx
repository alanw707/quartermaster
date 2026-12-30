import type { ComponentChildren } from "preact";
import { useRef } from "preact/hooks";

/** The top layer keeps actions clear of the scrollable list and narrow pane edges. */
export function Actions({ name, children }: { name: string; children: ComponentChildren }) {
  const panel = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  return <>
    <button type="button" ref={trigger} tabIndex={-1} class="sidebar-icon" aria-label={`Actions: ${name}`} title="Actions" aria-expanded="false" onClick={e => {
      const box = panel.current!;
      const rect = e.currentTarget.getBoundingClientRect();
      box.showPopover();
      box.style.left = `${Math.max(4, rect.right - box.offsetWidth)}px`;
      box.style.top = `${rect.bottom + box.offsetHeight < innerHeight ? rect.bottom : Math.max(4, rect.top - box.offsetHeight)}px`;
      box.querySelector('button')?.focus();
    }}>···</button>
    <div ref={panel} popover="auto" class="row-actions" role="group" aria-label={`Actions: ${name}`}
      onToggle={e => trigger.current?.setAttribute("aria-expanded", String(e.currentTarget.matches(":popover-open")))}
      onFocusOut={e => { if (e.relatedTarget instanceof Node && !e.currentTarget.contains(e.relatedTarget)) e.currentTarget.hidePopover(); }}
      onClickCapture={e => {
        const button = (e.target as Element).closest("button");
        if (!button || button.matches(".delete-session") || button.closest(".delete-confirm")) return;
        e.currentTarget.hidePopover();
        trigger.current?.focus();
      }}>
      {children}
    </div>
  </>;
}
