/**
 * The message queue (milestone five, ticket 05): messages waiting for the
 * running turn to take them. A steer is taken after the current batch of tool
 * calls, before the next request; a follow-up when the loop would otherwise
 * stop. Both are taken whole (Pi's mode `all`).
 *
 * The queue is in memory only: a message is recorded when the loop takes it,
 * never when it is queued (story 29). It takes messages only while a turn
 * runs (`open`), and `close` hands back whatever was left, as an interrupt does.
 *
 * Anything may queue: the app's composer through `qm serve`, a line typed in
 * `qm run`, and later an extension's `sendMessage` (ticket 03).
 */

/** How a queued message is delivered: `steer` after the current batch of tool calls, `followUp` once the loop would stop. */
export type QueueKind = "steer" | "followUp";

/**
 * A message waiting in the queue; `id` names it for an edit or a removal
 * until it is taken. `by`: the extension that sent it (`sendMessage`, ticket
 * 03), absent for the developer's own; it is recorded on the `user_message`.
 */
export type QueuedMessage = {
  image?: import("./chat-image.ts").ChatImage;
  images?: import("./chat-image.ts").ChatImage[];
  id: string;
  text: string;
  kind: QueueKind;
  by?: string;
};

/** Whether a client's `kind` names a queue kind. */
export const isQueueKind = (value: unknown): value is QueueKind => value === "steer" || value === "followUp";

/** A message queued while no turn runs, or once the turn has stopped taking them. The API answers 409. */
export class QueueClosed extends Error {}

/** The running turn's queue (see the file's comment); `Session.queue` holds one per session. */
export class MessageQueue {
  private pending: QueuedMessage[] = [];
  private taking = false;
  private next = 1;

  /** `changed` hears the whole queue after every change. */
  constructor(private readonly changed: (items: QueuedMessage[]) => void = () => {}) {}

  /** The messages waiting, oldest first; copies. */
  get items(): QueuedMessage[] {
    return this.pending.map((item) => ({ ...item }));
  }

  /** Whether the queue takes messages: from a turn's start until it stops taking them. */
  get open(): boolean {
    return this.taking;
  }

  /** Queue a message for the running turn. Throws `QueueClosed` when no turn takes it. */
  add(text: string, kind: QueueKind, by?: string, images?: QueuedMessage["images"] | QueuedMessage["image"]): QueuedMessage {
    if (!this.taking) throw new QueueClosed("no turn is running to take the message; send it as a message instead");
    const list = Array.isArray(images) ? images : images ? [images] : undefined;
    const item: QueuedMessage = {
      id: `q${this.next++}`,
      text,
      kind,
      ...(list?.length ? { images: list, ...(list.length === 1 ? { image: list[0] } : {}) } : {}),
      ...(by !== undefined ? { by } : {}),
    };
    this.pending.push(item);
    this.tell();
    return { ...item };
  }

  /** Promote in place so delivery, removal and a second click cannot duplicate a message. */
  promote(id: string): boolean {
    const item = this.pending.find(each => each.id === id && each.kind === "followUp" && each.by === undefined);
    if (!item || !this.taking) return false;
    item.kind = "steer";
    this.tell();
    return true;
  }

  /** Change a waiting message's text. False when no message waits with this id (unknown, or taken already). */
  edit(id: string, text: string): boolean {
    const item = this.pending.find((each) => each.id === id);
    if (!item) return false;
    item.text = text;
    this.tell();
    return true;
  }

  /** Take a waiting message out. False when none waits with this id. */
  remove(id: string): boolean {
    const before = this.pending.length;
    this.pending = this.pending.filter((each) => each.id !== id);
    if (this.pending.length === before) return false;
    this.tell();
    return true;
  }

  /** Take every waiting message of these kinds, oldest first; the rest wait on. */
  take(kinds: readonly QueueKind[]): QueuedMessage[] {
    const taken = this.pending.filter((each) => kinds.includes(each.kind));
    if (taken.length === 0) return [];
    this.pending = this.pending.filter((each) => !kinds.includes(each.kind));
    this.tell();
    return taken;
  }

  /** A turn starts: messages are taken from now on. */
  openForTurn(): void {
    this.taking = true;
  }

  /** The turn takes no more: further messages are refused, and those still waiting are handed back. */
  close(): QueuedMessage[] {
    this.taking = false;
    const left = this.pending;
    this.pending = [];
    if (left.length > 0) this.tell();
    return left;
  }

  private tell(): void {
    this.changed(this.items);
  }
}
