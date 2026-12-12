import { expect, test } from "bun:test";
import { localTime } from "../ui/format.ts";
import { endWords, folderLabels } from "../ui/state/session-words.ts";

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
