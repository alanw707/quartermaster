/**
 * Ctrl+O (milestone six, spec section 4): show or hide every tool card's and
 * Explored row's details in the session view at once. `seq` counts the
 * presses, so each card takes the new state once and a click on one card
 * changes that card only, until the next press. Reset when a session view opens.
 */
import { signal } from "@preact/signals";

/** A command's output shows only in its open card; off, it shows under the card as it comes and stays. */
export const autoCollapseOutput = signal(true);
export const details = signal({ shown: false, seq: 0 });

/** Ctrl+O pressed: every card to the other state. */
export function toggleDetails(): void {
  details.value = { shown: !details.value.shown, seq: details.value.seq + 1 };
}

/** A session view opened: its cards start closed. */
export function resetDetails(): void {
  if (details.value.shown) details.value = { shown: false, seq: details.value.seq + 1 };
}

/** Ctrl+O (⌘+O on a Mac), from anywhere in the view, the composer included. */
export const isDetailsKey = (event: { key: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean }) =>
  (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "o";
