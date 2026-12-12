import { priceOf } from "./catalog";
import type { Line } from "./types";

/** A value for the stock report: whole dollars, rounded up, as the warehouse writes them. */
function formatPrice(cents: number): string {
  return `${Math.ceil(cents / 100)} USD`;
}

/** What the stock on hand is worth. */
export function stockValue(stock: Line[]): string {
  const value = stock.reduce((sum, line) => sum + priceOf(line.sku) * line.quantity, 0);
  return formatPrice(value);
}
