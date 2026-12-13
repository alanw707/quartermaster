/** One line of an order: so many of one item. */
export type Line = { sku: string; quantity: number };

/** An order: its lines and, perhaps, a discount code. */
export type Order = { lines: Line[]; code?: string };
