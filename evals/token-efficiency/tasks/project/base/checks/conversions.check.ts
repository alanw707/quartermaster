import { expect, test } from "bun:test";
import { acresToHectares, gallonsToLitres, inchesToCentimetres, poundsToKilograms } from "../src/units";

// Accepts the fix of the four wrong conversions in src/units.ts.

test("the four conversions are right", () => {
  expect(inchesToCentimetres(1)).toBeCloseTo(2.54, 10);
  expect(poundsToKilograms(1)).toBeCloseTo(0.45359237, 10);
  expect(gallonsToLitres(1)).toBeCloseTo(3.785411784, 10);
  expect(acresToHectares(1)).toBeCloseTo(0.40468564224, 10);
});
