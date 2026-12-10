import type { AskedDialog, DialogAnswer } from "./dialogs.ts";
import type { LineReader } from "./input.ts";

/**
 * `qm run`'s dialogs (ticket 04): an extension's question asked on the
 * terminal, from the session's one `LineReader`, so a dialog takes the next
 * line as a permission prompt does.
 *
 *   confirm  `[y]es · [n]o`, asked again until it is one of them;
 *   select   a numbered list, then the number; an empty line chooses none;
 *   input    one line, taken as typed.
 *
 * Input ending answers undefined, as the app's Cancel does; so does `signal`
 * aborting (the session's end answered it), and the line not yet read stays unread.
 */
export async function askOnTerminal(dialog: AskedDialog, input: LineReader, write: (text: string) => void, signal?: AbortSignal): Promise<DialogAnswer> {
  const heading = `\n[${dialog.by}] ${dialog.title}`;
  switch (dialog.kind) {
    case "confirm": {
      write(`${heading}\n${dialog.message ? `${dialog.message}\n` : ""}`);
      for (;;) {
        write("[y]es · [n]o ");
        const line = await input.next(signal);
        if (line === undefined) return undefined;
        const answer = line.trim().toLowerCase();
        if (answer === "y" || answer === "yes") return true;
        if (answer === "n" || answer === "no") return false;
      }
    }
    case "select": {
      const { options } = dialog;
      write(`${heading}\n${options.map((option, i) => `  ${i + 1}. ${option}\n`).join("")}`);
      for (;;) {
        write(`Choose 1-${options.length} (Enter for none): `);
        const line = await input.next(signal);
        if (line === undefined) return undefined;
        const answer = line.trim();
        if (answer === "") return undefined;
        const chosen = /^\d+$/.test(answer) ? options[Number(answer) - 1] : undefined;
        if (chosen !== undefined) return chosen;
      }
    }
    case "input":
      write(`${heading}${dialog.placeholder ? ` (${dialog.placeholder})` : ""}: `);
      return input.next(signal);
  }
}
