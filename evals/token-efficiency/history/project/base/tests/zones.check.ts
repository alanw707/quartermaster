import { expect, test } from "bun:test";
import { costOf, labelOf, totalOf } from "../src/index";
import type { Shipment, Zone } from "../src/types";

const ZONES: Zone[] = ["north", "south", "east", "west", "central", "coast", "mountain", "valley", "harbour", "plains"];
const ship = (zone: Zone, weightKg: number, qty: number): Shipment => ({ id: "S-1", zone, weightKg, qty });

for (const zone of ZONES) {
  test(`${zone}: a weight on a band's edge pays that band, not the next`, async () => {
    const { RATES } = await import(`../src/zones/${zone}`);
    expect(costOf(ship(zone, 0.5, 1))).toBe(RATES[1].cents);
    expect(costOf(ship(zone, 0.5, 3))).toBe(RATES[1].cents * 3);
  });

  test(`${zone}: heavier than every band pays the last band`, async () => {
    const { RATES } = await import(`../src/zones/${zone}`);
    expect(costOf(ship(zone, 1000, 2))).toBe(RATES[RATES.length - 1].cents * 2);
  });

  test(`${zone}: the label names the items, the weight and the zone`, async () => {
    const { ZONE } = await import(`../src/zones/${zone}`);
    expect(labelOf(ship(zone, 0.5, 3))).toBe(`S-1: 3 × 0.5 kg to ${ZONE}`);
  });
}

test("a list's total is the sum of its shipments", () => {
  const list = [ship("north", 0.3, 1), ship("coast", 2, 4), ship("plains", 7.25, 2)];
  expect(totalOf(list)).toBe(list.reduce((sum, s) => sum + costOf(s), 0));
});
