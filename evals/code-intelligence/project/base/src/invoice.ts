import { subtotal, total } from "./cart";
import { findItem } from "./catalog";
import { discountFor } from "./discount";
import { formatPrice } from "./money";
import type { Order } from "./types";

/** The invoice's lines: one per order line, the discount, and the total. */
export function invoiceLines(order: Order): string[] {
  const lines = order.lines.map((line) => {
    const item = findItem(line.sku);
    return `${item.name} x${line.quantity}: ${formatPrice(item.price * line.quantity)}`;
  });
  if (order.code) lines.push(`Discount ${order.code}: -${formatPrice(discountFor(subtotal(order), order.code))}`);
  lines.push(`Total: ${formatPrice(total(order))}`);
  return lines;
}
