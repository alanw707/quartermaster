import { orderCents, type Order } from "./orders";

/** A one-line receipt: "Receipt A-1: $12.60 paid", or "refunded" for a negative total. */
export function receipt(order: Order): string {
  const cents = orderCents(order);
  const amount = "$" + (cents / 100).toFixed(2);
  return `Receipt ${order.id}: ${amount} ${cents < 0 ? "refunded" : "paid"}`;
}

/** Receipts for several orders, one per line. */
export function receipts(orders: readonly Order[]): string {
  return orders.map(receipt).join("\n");
}
