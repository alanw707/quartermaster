import { subtotal, total } from "./cart";
import { discountFor as discount } from "./discount";
import { formatPrice } from "./money";
import type { Order } from "./types";

/** The receipt handed to the customer. */
export function receipt(order: Order): string {
  const sub = subtotal(order);
  const saved = order.code ? discount(sub, order.code) : 0;
  const lines = [`Subtotal ${formatPrice(sub)}`];
  if (saved > 0) lines.push(`You saved ${formatPrice(saved)}`);
  lines.push(`Total ${formatPrice(total(order))}`);
  return lines.join("\n");
}
