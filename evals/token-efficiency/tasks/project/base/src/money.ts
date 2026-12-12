/** Money is kept in whole cents. */

/** Cents as dollars, with the sign in front: 1234 is "$12.34", -500 is "-$5.00". */
export function formatMoney(cents: number): string {
  const sign = cents < 0 ? "-" : "";
  return `${sign}$${(Math.abs(cents) / 100).toFixed(2)}`;
}

/** The sum of some amounts in cents. */
export function sumCents(amounts: readonly number[]): number {
  return amounts.reduce((sum, cents) => sum + cents, 0);
}

/** A share of an amount, to the nearest cent: `percentOf(1999, 10)` is 200. */
export function percentOf(cents: number, percent: number): number {
  return Math.round((cents * percent) / 100);
}
