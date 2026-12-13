/** Money is kept in whole cents. */
export type Cents = number;

/** Rounds an amount to a whole cent. */
export function roundCents(value: number): Cents {
  return Math.round(value);
}

/** "$12.34" for 1234 cents, "-$0.05" for -5. */
export function formatPrice(cents: Cents): string {
  const whole = roundCents(cents);
  const sign = whole < 0 ? "-" : "";
  const abs = Math.abs(whole);
  return `${sign}$${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}

/** 1234 for "12.34" or "$12.34". */
export function parseCents(text: string): Cents {
  const value = Number(text.trim().replace(/^\$/, ""));
  if (!Number.isFinite(value)) throw new Error(`not an amount: "${text}"`);
  return roundCents(value * 100);
}

/** Dollars as a number: 12.34 for 1234 cents. */
export function toDollars(cents: Cents): number {
  return cents / 100;
}

/** How far apart two amounts are. */
export function centsBetween(a: Cents, b: Cents): Cents {
  return Math.abs(a - b);
}
