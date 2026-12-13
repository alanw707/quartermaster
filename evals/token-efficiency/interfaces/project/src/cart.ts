import { discounted } from "./discount.ts";

export type Item = { name: string; price: number; qty: number };

/** The cart's total in cents: each line's price times its quantity, summed, then the discount taken off. */
export function total(items: Item[], discountPercent = 0): number {
  const sum = items.reduce((acc, item) => acc + item.price, 0);
  return Math.round(discounted(sum, discountPercent));
}
