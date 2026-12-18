import { afterEach, beforeEach, expect, test } from "bun:test";
import { appendFileSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appendedHas, appendedSince } from "../src/record-tail.ts";

/** Reading only what was appended to a record (record-tail.ts): whole lines, from the start again for another file. */

let dir: string;
let path: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "qm-tail-"));
  path = join(dir, "r.jsonl");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const size = () => statSync(path).size;

test("appendedSince reads whole lines, then only what was appended", () => {
  writeFileSync(path, '{"seq":0}\n{"seq":1}\n{"seq":2');
  const first = appendedSince(path, undefined, size());
  expect(first).toMatchObject({ text: '{"seq":0}\n{"seq":1}\n', reset: true });
  appendFileSync(path, '}\n{"seq":3}\n');
  const next = appendedSince(path, first.mark, size());
  expect(next).toMatchObject({ text: '{"seq":2}\n{"seq":3}\n', reset: false });
  // Unchanged: nothing new.
  expect(appendedSince(path, next.mark, size()).text).toBe("");
});

test("a record that is not the one marked is read from its start", () => {
  writeFileSync(path, '{"seq":0,"id":"a"}\n{"seq":1}\n');
  const mark = appendedSince(path, undefined, size()).mark;
  writeFileSync(path, '{"seq":0,"id":"b"}\n{"seq":1}\n{"seq":2}\n');
  expect(appendedSince(path, mark, size())).toMatchObject({ text: '{"seq":0,"id":"b"}\n{"seq":1}\n{"seq":2}\n', reset: true });
  writeFileSync(path, '{"seq":0,"id":"b"}\n');
  expect(appendedSince(path, mark, size()).reset).toBe(true);
});

test("appendedHas finds a needle across chunks, only in whole lines, and only in what was appended", async () => {
  const needle = '"improvement_proposal"';
  // A long line puts the needle across the 1 MiB chunk boundary.
  const pad = "x".repeat(1024 * 1024 - 12);
  writeFileSync(path, `{"seq":0}\n{"a":"${pad}${needle}"}\n{"seq":2,"b":${needle}`);
  const first = await appendedHas(path, undefined, size(), needle);
  expect(first.found).toBe(true);
  writeFileSync(path, `{"seq":0}\n{"seq":1,"b":${needle}`);
  const partial = await appendedHas(path, undefined, size(), needle);
  expect(partial).toMatchObject({ found: false, reset: true });
  appendFileSync(path, "}\n");
  const finished = await appendedHas(path, partial.mark, size(), needle);
  expect(finished).toMatchObject({ found: true, reset: false });
  appendFileSync(path, '{"seq":2}\n');
  expect(await appendedHas(path, finished.mark, size(), needle)).toMatchObject({ found: false, reset: false });
});

test("appendedHas finds a needle in an unfinished line longer than a chunk once it is finished", async () => {
  const needle = '"improvement_proposal"';
  writeFileSync(path, `{"seq":0}\n{"a":${needle},"pad":"${"y".repeat(1024 * 1024 + 10)}`);
  const partial = await appendedHas(path, undefined, size(), needle);
  expect(partial.found).toBe(false);
  appendFileSync(path, '"}\n');
  expect((await appendedHas(path, partial.mark, size(), needle)).found).toBe(true);
});
