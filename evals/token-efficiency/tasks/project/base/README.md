# almanac

Small helpers for a bookshop's paperwork: unit conversions, text, money, statistics, invoices, receipts and a sales
report. Money is kept in whole cents.

- `bun install`, then `bun run typecheck` and `bun test`.
- `checks/` holds acceptance checks for particular changes, run one at a time: `bun test ./checks/<name>.check.ts`.

## Modules

- `src/units.ts`: every unit of a kind to every other (length, mass, volume, time, area), and `CONVERSIONS` by name.
- `src/text.ts`: `slugify`, `titleCase`, `truncate`, `wordCount`, `initials`, `plural`, `capitalise`, `listWords`.
- `src/money.ts`: `formatMoney`, `sumCents`, `percentOf`.
- `src/stats.ts`: `sum`, `mean`, `min`, `max`.
- `src/orders.ts`: orders and their lines, `lineCents`, `orderCents`, `SAMPLE_ORDERS`.
- `src/invoice.ts`, `src/receipt.ts`, `src/report.ts`: the paperwork.
