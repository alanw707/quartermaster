import { orderCents, type Order } from "./orders";
import { max, mean, min, sum } from "./stats";
import { plural } from "./text";

/** A summary of some orders: how many, their total, and the mean, smallest and largest order. Amounts are dollars. */
export function salesReport(orders: readonly Order[]): string {
  const totals = orders.map(orderCents);
  const dollars = (cents: number) => "$" + (cents / 100).toFixed(2);
  return [
    `Sales: ${plural(orders.length, "order")}`,
    `Total: ${dollars(sum(totals))}`,
    `Mean order: ${dollars(Math.round(mean(totals)))}`,
    `Smallest order: ${dollars(min(totals))}`,
    `Largest order: ${dollars(max(totals))}`,
  ].join("\n");
}
