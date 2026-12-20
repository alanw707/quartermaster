import { expect, test } from "bun:test";
import { firstOpenTurn, type ChainTurn } from "../ui/state/turn-chain.ts";

const turn = (...rows: ChainTurn["rows"]): ChainTurn => ({ rows });
const dev = { role: "developer" }, steer = { role: "developer", steer: true }, work = { role: "work" }, reply = { role: "reply" }, usage = { role: "work", ends: true };

test("a steer keeps the unfinished turn it interrupted open while the redirected turn runs (#121)", () => {
  const turns = [turn(dev, work, reply), turn(steer, reply), turn(steer, reply)];
  expect(firstOpenTurn(turns, true)).toBe(0);
  expect(firstOpenTurn(turns, false)).toBe(3);
});

test("a steer that starts a run after the earlier turn ended leaves that turn finished", () => {
  // A Studio worker assignment between turns: the earlier turn has its usage, then a steer opens the next run.
  expect(firstOpenTurn([turn(dev, work, reply, usage), turn(steer, work)], true)).toBe(1);
});

test("a plain message never reopens the turn before it, and an apart row stops a chain", () => {
  expect(firstOpenTurn([turn(dev, reply), turn(dev, reply)], true)).toBe(1);
  expect(firstOpenTurn([turn(dev, reply), { rows: [{ role: "apart" }], apart: true }, turn(steer, reply)], true)).toBe(2);
  expect(firstOpenTurn([turn(dev, reply, usage)], true)).toBe(1);
});
