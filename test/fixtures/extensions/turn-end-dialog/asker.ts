// An extension whose `turn_end` handler asks a dialog later, without awaiting it (milestone five, ticket 03):
// by then `qm run`'s prompt is already waiting for the next line, and the dialog must get it instead.
export default function asker(qm: any) {
  qm.on("turn_end", ({ turn }: { turn: number }) => {
    if (turn !== 1) return;
    setTimeout(() => void qm.ui.confirm("Another round?").then((answer: unknown) => qm.ui.notify(`answer: ${String(answer)}`)), 300);
  });
}
