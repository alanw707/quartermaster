import { priceOf } from "./catalog";
import { discountFor } from "./discount";
import { formatPrice, type Cents } from "./money";
import type { Order } from "./types";

/** The order's lines added up, before any discount. */
export function subtotal(order: Order): Cents {
  return order.lines.reduce((sum, line) => sum + priceOf(line.sku) * line.quantity, 0);
}

/** What the order costs, its discount taken off. */
export function total(order: Order): Cents {
  const sub = subtotal(order);
  return sub - (order.code ? discountFor(sub, order.code) : 0);
}

/** "3 items, $21.00". */
export function cartSummary(order: Order): string {
  const count = order.lines.reduce((sum, line) => sum + line.quantity, 0);
  return `${count} ${count === 1 ? "item" : "items"}, ${formatPrice(total(order))}`;
}
