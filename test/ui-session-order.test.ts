import { expect, test } from "bun:test";
import { newestFirst } from "../ui/state/session-order.ts";

/** #40: the app lists sessions in the core's order, so sessions started in the same second keep their start order. */
test("sessions list newest first by start second, then by their start to the millisecond, then by id", () => {
  const entry = (id: string, started?: string) => ({ id, ...(started ? { started } : {}) });
  const sessions = [
    entry("20261218-100000-zzzzzz", "2026-12-18T10:00:00.100Z"),
    entry("20261218-100000-aaaaaa", "2026-12-18T10:00:00.900Z"),
    entry("20261218-095959-mmmmmm", "2026-12-18T09:59:59.999Z"),
    entry("20261218-100001-bbbbbb", "2026-12-18T10:00:01.000Z"),
    entry("20261218-100000-cccccc"),
  ];
  expect(sessions.sort(newestFirst).map((s) => s.id)).toEqual([
    "20261218-100001-bbbbbb",
    "20261218-100000-aaaaaa",
    "20261218-100000-zzzzzz",
    "20261218-100000-cccccc",
    "20261218-095959-mmmmmm",
  ]);
});
