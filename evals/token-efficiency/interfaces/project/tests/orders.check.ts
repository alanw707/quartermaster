import { expect, test } from "bun:test";
import { total } from "../src/cart.ts";
import { describe, backoff } from "../src/client.ts";
import { loadConfig } from "../src/config.ts";

test("one item, no discount", () => {
  expect(total([{ name: "pen", price: 250, qty: 1 }])).toBe(250);
});

test("the client is described from the config", () => {
  expect(describe(loadConfig())).toBe("orders: 30s, 3 retries");
  expect(backoff(loadConfig(), 1)).toBe(7500);
});
