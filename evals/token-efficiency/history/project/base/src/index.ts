import type { Shipment } from "./types";
import { northCost, northLabel } from "./zones/north";
import { southCost, southLabel } from "./zones/south";
import { eastCost, eastLabel } from "./zones/east";
import { westCost, westLabel } from "./zones/west";
import { centralCost, centralLabel } from "./zones/central";
import { coastCost, coastLabel } from "./zones/coast";
import { mountainCost, mountainLabel } from "./zones/mountain";
import { valleyCost, valleyLabel } from "./zones/valley";
import { harbourCost, harbourLabel } from "./zones/harbour";
import { plainsCost, plainsLabel } from "./zones/plains";

const ZONES = {
  north: { cost: northCost, label: northLabel },
  south: { cost: southCost, label: southLabel },
  east: { cost: eastCost, label: eastLabel },
  west: { cost: westCost, label: westLabel },
  central: { cost: centralCost, label: centralLabel },
  coast: { cost: coastCost, label: coastLabel },
  mountain: { cost: mountainCost, label: mountainLabel },
  valley: { cost: valleyCost, label: valleyLabel },
  harbour: { cost: harbourCost, label: harbourLabel },
  plains: { cost: plainsCost, label: plainsLabel },
};

/** What a shipment costs, in cents, by its zone's table. */
export function costOf(shipment: Shipment): number {
  return ZONES[shipment.zone].cost(shipment);
}

/** A shipment's label, as its zone writes it. */
export function labelOf(shipment: Shipment): string {
  return ZONES[shipment.zone].label(shipment);
}

/** What a list of shipments costs in all, in cents. */
export function totalOf(shipments: Shipment[]): number {
  return shipments.reduce((sum, shipment) => sum + costOf(shipment), 0);
}
