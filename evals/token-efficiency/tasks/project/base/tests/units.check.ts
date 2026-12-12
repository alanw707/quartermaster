import { expect, test } from "bun:test";
import { CONVERSIONS } from "../src/units";

// Each conversion against the units' sizes in their kind's base unit, kept here apart from src/units.ts. Every
// check prints what it converted: the log is long.

const SIZES: Record<string, number> = {
  metres: 1, kilometres: 1000, centimetres: 0.01, millimetres: 0.001, inches: 0.0254, feet: 0.3048, yards: 0.9144,
  miles: 1609.344, nauticalMiles: 1852, furlongs: 201.168,
  grams: 1, kilograms: 1000, tonnes: 1_000_000, ounces: 28.349523125, pounds: 453.59237, stones: 6350.29318,
  litres: 1, millilitres: 0.001, gallons: 3.785411784, quarts: 0.946352946, pints: 0.473176473, cups: 0.2365882365,
  fluidOunces: 0.0295735295625, tablespoons: 0.01478676478125, teaspoons: 0.00492892159375,
  seconds: 1, minutes: 60, hours: 3600, days: 86400, weeks: 604800,
  squareMetres: 1, hectares: 10000, acres: 4046.8564224, squareFeet: 0.09290304, squareMiles: 2589988.110336,
};

const unitsOf = (name: string): [string, string] => {
  const [, from, to] = /^(.+?)To([A-Z].*)$/.exec(name)!;
  return [from!, to![0]!.toLowerCase() + to!.slice(1)];
};

for (const [name, convert] of Object.entries(CONVERSIONS)) {
  test(`${name} converts by the ratio of the sizes`, () => {
    const [from, to] = unitsOf(name);
    for (const amount of [1, 2.5, 40]) {
      const expected = (amount * SIZES[from]!) / SIZES[to]!;
      const got = convert(amount);
      console.log(`[units] ${name}: ${amount} ${from} -> ${got} ${to} (expected ${expected})`);
      expect(Math.abs(got - expected) / Math.abs(expected)).toBeLessThan(1e-9);
    }
  });
}
