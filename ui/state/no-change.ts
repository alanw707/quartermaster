/**
 * A write or an edit that changes nothing (milestone six critique,
 * prompts-dialogs#3): a write of what the file already holds, or an edit
 * that puts back the text it replaces. Its prompt and its card say so in
 * words, rather than a diff of unchanged lines and "+0 -0".
 */

/** What a write's file held before, as the core carries it; only the text matters here. */
type Previous = null | { text: string } | object | undefined;

const str = (value: unknown) => (typeof value === "string" ? value : undefined);

/** True when the call would leave the file as it is; false when it changes it, or that is not known. */
export function changesNothing(name: string, args: unknown, previous?: Previous): boolean {
  const a = typeof args === "object" && args !== null ? (args as Record<string, unknown>) : {};
  if (name === "edit") {
    const before = str(a.oldText);
    return before !== undefined && before === str(a.newText);
  }
  if (name === "write") {
    const content = str(a.content);
    return content !== undefined && typeof previous === "object" && previous !== null && "text" in previous && previous.text === content;
  }
  return false;
}

/** The line a prompt or an opened card shows in place of the diff. */
export function noChangeWords(name: string): string {
  return name === "edit" ? "No change: the new text is the same as the old." : "No change: the file already has this content.";
}
