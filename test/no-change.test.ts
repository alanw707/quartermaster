import { expect, test } from "bun:test";
import { changesNothing, noChangeWords } from "../ui/state/no-change.ts";

test("a write of what the file already holds changes nothing; a new file or other content does", () => {
  expect(changesNothing("write", { path: "a.txt", content: "a\nb\n" }, { text: "a\nb\n" })).toBe(true);
  expect(changesNothing("write", { path: "a.txt", content: "a\nb\n" }, { text: "a\n" })).toBe(false);
  // A new file, an empty one included, is a change.
  expect(changesNothing("write", { path: "a.txt", content: "" }, null)).toBe(false);
  // Not known (too large to carry, or an old record): not said to change nothing.
  expect(changesNothing("write", { path: "a.txt", content: "a" }, { omitted: "too_large" })).toBe(false);
  expect(changesNothing("write", { path: "a.txt", content: "a" }, undefined)).toBe(false);
});

test("an edit that puts back the same text changes nothing; other tools never say so", () => {
  expect(changesNothing("edit", { path: "a.txt", oldText: "x", newText: "x" })).toBe(true);
  expect(changesNothing("edit", { path: "a.txt", oldText: "x", newText: "y" })).toBe(false);
  expect(changesNothing("shell", { command: "ls" })).toBe(false);
  expect(noChangeWords("write")).toBe("No change: the file already has this content.");
  expect(noChangeWords("edit")).toBe("No change: the new text is the same as the old.");
});
