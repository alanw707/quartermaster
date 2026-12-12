import { lineCents, orderCents, type Order } from "./orders";
import { plural } from "./text";

/** An order's invoice: a line per order line, then the total. Amounts are dollars. */
export function invoice(order: Order): string {
  const lines = order.lines.map((line) => `${line.product} x${line.quantity}: ${"$" + (lineCents(line) / 100).toFixed(2)}`);
  const items = order.lines.reduce((n, line) => n + Math.abs(line.quantity), 0);
  return [`Invoice ${order.id} for ${order.customer} (${plural(items, "item")})`, ...lines, `Total: ${"$" + (orderCents(order) / 100).toFixed(2)}`].join("\n");
}
