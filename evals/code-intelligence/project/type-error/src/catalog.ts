import { parseCents, type Cents } from "./money";

/** An item the shop sells. */
export type Item = { sku: string; name: string; price: Cents };

const ITEMS: Item[] = [
  { sku: "tea", name: "Green tea", price: parseCents("4.50") },
  { sku: "mug", name: "Mug", price: parseCents("12.00") },
  { sku: "pot", name: "Teapot", price: parseCents("$31.25") },
];

/** The item with this SKU; throws for one the shop does not sell. */
export function findItem(sku: string): Item {
  const item = ITEMS.find((candidate) => candidate.sku === sku);
  if (!item) throw new Error(`no item "${sku}"`);
  return item;
}

/** The price of one of the item, in cents. */
export function priceOf(sku: string) {
  return findItem(sku).price.toFixed(0);
}
