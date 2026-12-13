/** A price after a percentage discount; `percent` is from 0 to 100. */
export function discounted(price: number, percent: number): number {
  return price - price * percent;
}
