import { expect, test } from "bun:test";
import { localTime, shortFigures } from "../ui/format.ts";
import { endWords, folderLabels, sharedCostUnit } from "../ui/state/session-words.ts";

/** How the sidebar and the sessions list word a session: its end, its folder's name, its time. */

test("an end reason is said in plain words, never as its code", () => {
  expect(endWords("user_exit")).toBe("ended");
  expect(endWords("app_closed")).toBe("ended when the app closed");
  expect(endWords("interrupt")).toBe("ended by interrupt");
  expect(endWords("interrupted_twice")).toBe("ended by interrupt");
  expect(endWords("handoff")).toBe("handed off");
  expect(endWords("handoff", true)).toBe("Handoff drafted, not started");
  expect(endWords("user_exit", true)).toBe("ended, Handoff not started");
  expect(endWords(undefined)).toBe("ended");
});

test("a folder is named by its last segment, and by as many more as it takes to tell two with the same last one apart", () => {
  const labels = folderLabels(["C:\\work\\api", "C:\\home\\api", "C:\\work\\web", "D:\\a\\x\\lib", "D:\\b\\x\\lib", "(unknown folder)"]);
  expect([...labels.values()]).toEqual(["work\\api", "home\\api", "web", "a\\x\\lib", "b\\x\\lib", "(unknown folder)"]);
  // Case does not tell folders apart on Windows.
  expect([...folderLabels(["C:\\one\\Api", "C:\\two\\api"]).values()]).toEqual(["one\\Api", "two\\api"]);
});

test("a time is shown in this machine's zone", () => {
  const iso = "2026-12-12T01:45:00.000Z";
  const date = new Date(iso);
  const two = (n: number) => String(n).padStart(2, "0");
  expect(localTime(iso)).toBe(`${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())} ${two(date.getHours())}:${two(date.getMinutes())}`);
  expect(localTime(undefined)).toBe("?");
});

test("costs that share a provider and unit say it once, in the heading; mixed ones are kept whole", () => {
  expect(sharedCostUnit(["$0.016455 (anthropic, USD)", "no turns", "$0.5 (anthropic, USD)", "price unknown (anthropic)"])).toEqual({
    unit: "anthropic, USD",
    cells: ["$0.016455", "no turns", "$0.5", "price unknown (anthropic)"],
  });
  expect(sharedCostUnit(["$0.1 (anthropic, USD)", "3.000000 (copilot, credits)"]).unit).toBeUndefined();
  expect(sharedCostUnit(["$0.1 (anthropic, USD, counted locally)", "$0.2 (anthropic, USD)"]).unit).toBeUndefined();
  expect(sharedCostUnit(["$0.1 (anthropic, USD) + [3.0 (copilot, credits) = $0.03 (copilot, USD)]", "$0.2 (anthropic, USD)"]).unit).toBeUndefined();
  expect(sharedCostUnit(["no turns"]).unit).toBeUndefined();
});

test("a cost in a list reads as it does in the chat", () => {
  expect(shortFigures("$0.000420")).toBe("$0.00042");
  expect(shortFigures("Total: $0.061800 (anthropic, USD) over 2 sessions")).toBe("Total: $0.062 (anthropic, USD) over 2 sessions");
  expect(shortFigures("3.000000 (copilot, credits)")).toBe("3 (copilot, credits)");
  expect(shortFigures("price unknown (gpt-5.1)")).toBe("price unknown (gpt-5.1)");
});
