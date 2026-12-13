/** A shipment: `qty` items, each of `weightKg`, to one zone. */
export type Shipment = {
  id: string;
  zone: Zone;
  weightKg: number;
  qty: number;
};

export type Zone = "north" | "south" | "east" | "west" | "central" | "coast" | "mountain" | "valley" | "harbour" | "plains";

/** A weight band: up to `upToKg` (inclusive), each item costs `cents`. */
export type Band = { upToKg: number; cents: number; note: string };
