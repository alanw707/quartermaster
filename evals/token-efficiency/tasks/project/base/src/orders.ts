/** Orders: a customer's lines, each a product, a quantity and a unit price in cents. A refund line has a negative quantity. */

export type OrderLine = { product: string; quantity: number; unitCents: number };
export type Order = { id: string; customer: string; lines: OrderLine[] };

/** A line's amount in cents. */
export function lineCents(line: OrderLine): number {
  return line.quantity * line.unitCents;
}

/** An order's total in cents. */
export function orderCents(order: Order): number {
  return order.lines.reduce((sum, line) => sum + lineCents(line), 0);
}

/** Some orders, for the reports and the tests. */
export const SAMPLE_ORDERS: Order[] = [
  { id: "A-1", customer: "Ada", lines: [{ product: "notebook", quantity: 2, unitCents: 450 }, { product: "pen", quantity: 3, unitCents: 120 }] },
  { id: "A-2", customer: "Brendan", lines: [{ product: "atlas", quantity: 1, unitCents: 3200 }] },
  { id: "A-3", customer: "Chen", lines: [{ product: "pen", quantity: 10, unitCents: 120 }, { product: "notebook", quantity: -1, unitCents: 450 }] },
  { id: "A-4", customer: "Dara", lines: [{ product: "almanac", quantity: 1, unitCents: 1599 }, { product: "bookmark", quantity: 4, unitCents: 75 }] },
  { id: "A-5", customer: "Ezra", lines: [{ product: "atlas", quantity: -1, unitCents: 3200 }] },
];
