# Depots

Shipping rates for ten delivery zones. Each zone's module in `src/zones/` has its rate table (weight bands, in
kilograms, and a price per item in cents) and two functions: the cost of a shipment and its label. `src/index.ts`
picks the zone. `bun test` runs the tests in `tests/`.
