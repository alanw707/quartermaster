/** What firstOpenTurn reads of a turn (turns.tsx): its rows' roles, ends and steers, and whether it stands apart. */
export type ChainTurn = { rows: readonly { role: string; ends?: boolean; steer?: boolean }[]; apart?: boolean };

/**
 * The first turn still open: the last while it runs, and each unfinished turn a steer interrupted before it. A steer
 * redirects the work without finishing it, so the earlier progress stays in sight until the work ends (#121).
 */
export function firstOpenTurn(turns: readonly ChainTurn[], running: boolean): number {
  let open = turns.length;
  const last = turns.at(-1);
  if (!running || !last || last.apart || last.rows.some((row) => row.ends)) return open;
  open--;
  while (open > 0 && !turns[open - 1]!.apart && !turns[open - 1]!.rows.some((row) => row.ends)
    && turns[open]!.rows.find((row) => row.role === "developer")?.steer) open--;
  return open;
}

