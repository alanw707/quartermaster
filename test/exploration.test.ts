import { expect, test } from "bun:test";
import { exploredLine, failed, foundNothing, groupExploration, type GroupableRow } from "../ui/state/exploration.ts";
import { isDetailsKey } from "../ui/state/details.ts";

/**
 * Milestone six, spec section 5: which calls fold into one Explored row, and
 * which searches are dimmed rather than failed.
 */

type R = GroupableRow & { name: string };
const call = (key: number, toolName: string): R => ({ key, toolName, name: `${toolName}${key}` });
const silent = (key: number): R => ({ key, silent: true, name: `result${key}` });
const other = (key: number, name: string): R => ({ key, name });
const group = (rows: R[]) => groupExploration(rows, (run) => ({ key: run[0]!.key, name: `explored(${run.map((row) => row.name).join(",")})` })).map((row) => row.name);

test("two or more reads, lists and searches in a row are one row; their results between them do not break it", () => {
  expect(group([call(1, "read"), silent(2), call(3, "grep"), silent(4), call(5, "ls"), call(6, "find")])).toEqual(["explored(read1,result2,grep3,result4,ls5,find6)"]);
});

test("one exploring call alone stays a card", () => {
  expect(group([call(1, "read"), silent(2), other(3, "reply")])).toEqual(["read1", "result2", "reply"]);
});

test("anything else ends the run: a write, a shell call, a reply; a result after the last call is not in the group", () => {
  expect(group([call(1, "read"), call(2, "read"), silent(3), call(4, "write"), call(5, "grep"), call(6, "grep"), other(7, "reply")])).toEqual([
    "explored(read1,read2)",
    "result3",
    "write4",
    "explored(grep5,grep6)",
    "reply",
  ]);
  expect(group([call(1, "read"), call(2, "shell"), call(3, "read")])).toEqual(["read1", "shell2", "read3"]);
});

test("a run still forming is keyed by its first row, so it grows in place", () => {
  const keyed = (rows: R[]) => groupExploration(rows, (run) => ({ key: run[0]!.key, name: "g" })).map((row) => row.key);
  expect(keyed([call(7, "read"), call(8, "grep")])).toEqual([7]);
  expect(keyed([call(7, "read"), call(8, "grep"), call(9, "ls")])).toEqual([7]);
});

test("the Explored line names what was looked at, cut with 'and N more'", () => {
  expect(exploredLine(["a.ts", "b.ts", "/pattern/ in src"])).toBe("a.ts, b.ts, /pattern/ in src");
  expect(exploredLine(["aaaaaaaaaa", "bbbbbbbbbb", "cccccccccc", "dddddddddd"], 25)).toBe("aaaaaaaaaa, bbbbbbbbbb and 2 more");
  expect(exploredLine(["a-very-long-first-subject"], 5)).toBe("a-very-long-first-subject");
});

const shell = (exit: number, output = "") => ({ text: `Exit code: ${exit}\n\n${output}`, isError: false });

test("a search that found nothing is dimmed, not failed", () => {
  expect(foundNothing("grep", { pattern: "x" }, { text: "No matches for /x/.", isError: false })).toBe(true);
  for (const command of ["grep -rn foo src", "rg foo", "findstr /s foo *.ts", "Select-String -Pattern foo -Path *.ts", "git grep foo", "cd src; rg foo"]) {
    expect(foundNothing("shell", { command }, shell(1))).toBe(true);
    expect(failed("shell", { command }, shell(1))).toBe(false);
  }
});

test("anything else that exits other than 0 is a failure, as before", () => {
  expect(foundNothing("shell", { command: "rg foo" }, shell(1, "rg: src: No such file"))).toBe(false);
  expect(failed("shell", { command: "rg foo" }, shell(2))).toBe(true);
  expect(failed("shell", { command: "bun test" }, shell(1))).toBe(true);
  expect(failed("shell", { command: "bun test" }, shell(0, "ok"))).toBe(false);
  expect(failed("read", { path: "x" }, { text: "no such file", isError: true })).toBe(true);
  expect(failed("shell", { command: "bun test" }, undefined)).toBe(false);
});

test("Ctrl+O and ⌘+O are the details key; with Shift or Alt they are not", () => {
  const key = (key: string, mods: Partial<{ ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean }>) =>
    isDetailsKey({ key, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...mods });
  expect(key("o", { ctrlKey: true })).toBe(true);
  expect(key("O", { metaKey: true })).toBe(true);
  expect(key("o", { ctrlKey: true, shiftKey: true })).toBe(false);
  expect(key("o", {})).toBe(false);
});
