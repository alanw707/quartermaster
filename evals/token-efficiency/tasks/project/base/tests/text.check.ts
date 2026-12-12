import { expect, test } from "bun:test";
import { capitalise, initials, listWords, plural, slugify, titleCase, truncate, wordCount } from "../src/text";

// Each check prints the cases it tried.

const cases = <T, R>(name: string, fn: (input: T) => R, table: [T, R][]) => {
  for (const [input, expected] of table) {
    test(`${name}(${JSON.stringify(input)}) is ${JSON.stringify(expected)}`, () => {
      const got = fn(input);
      console.log(`[text] ${name}(${JSON.stringify(input)}) -> ${JSON.stringify(got)}`);
      console.log(`[text]   expected ${JSON.stringify(expected)}; ${got === expected ? "same" : "different"}`);
      expect(got).toEqual(expected);
    });
  }
};

cases("slugify", slugify, [
  ["Hello World", "hello-world"],
  ["  Hello, World!  ", "hello-world"],
  ["The Old Man & the Sea", "the-old-man-the-sea"],
  ["already-a-slug", "already-a-slug"],
  ["2026 Almanac", "2026-almanac"],
]);
cases("titleCase", titleCase, [
  ["the old man", "The Old Man"],
  ["a tale of two cities", "A Tale Of Two Cities"],
  ["", ""],
]);
cases("truncate to 8", (text: string) => truncate(text, 8), [
  ["short", "short"],
  ["exactly8", "exactly8"],
  ["abcdefghij", "abcde..."],
  ["a much longer title than that", "a muc..."],
]);
cases("wordCount", wordCount, [
  ["", 0],
  ["   ", 0],
  ["one", 1],
  ["one two  three", 3],
]);
cases("initials", initials, [
  ["ada lovelace", "AL"],
  ["grace brewster murray hopper", "GBMH"],
]);
cases("plural", ([count, noun]: [number, string]) => plural(count, noun), [
  [[1, "item"], "1 item"],
  [[2, "item"], "2 items"],
  [[0, "item"], "0 items"],
  [[12, "order"], "12 orders"],
]);
cases("capitalise", capitalise, [
  ["almanac", "Almanac"],
  ["", ""],
]);
cases("listWords", listWords, [
  [[], ""],
  [["a"], "a"],
  [["a", "b"], "a and b"],
  [["a", "b", "c"], "a, b and c"],
]);
