import { expect, test } from "bun:test";
import { splitLinks, trashGroup } from "../src/workers/trash.ts";

test("preview distinguishes a hidden predecessor, a manual successor and a cross-folder worker", () => {
  const old = { id: "first", cwd: "a" };
  const chief = { id: "chief", cwd: "a", from: old.id, autoFrom: old.id };
  const worker = { id: "worker", cwd: "b", brief: { chief: old.id } };
  const next = { id: "next", cwd: "b", from: chief.id };
  const entries = [old, chief, worker, next, { id: "orphan", from: "missing" }];
  expect(splitLinks(entries, [chief])).toEqual({ handoffs: 2, workers: 0 });
  expect(splitLinks(entries, [worker])).toEqual({ handoffs: 0, workers: 1 });
  expect(splitLinks(entries, trashGroup(entries, { folder: "a" }))).toEqual({ handoffs: 1, workers: 0 });
  expect(splitLinks(entries, entries)).toEqual({ handoffs: 0, workers: 0 });
});
