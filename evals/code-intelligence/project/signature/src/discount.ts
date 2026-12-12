import type { Cents } from "./money";

/** Percent off, by code. */
const CODES: Record<string, number> = { WELCOME10: 10, HALF: 50 };

/** What a discount code takes off a subtotal; 0 for a code the shop does not know. */
export function discountFor({ subtotal, code }: { subtotal: Cents; code: string }): Cents {
  const percent = CODES[code] ?? 0;
  return Math.round((subtotal * percent) / 100);
}
