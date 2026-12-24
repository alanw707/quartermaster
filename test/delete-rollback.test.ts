import { expect, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import { join } from "node:path";
import { deleteSession } from "../src/delete.ts";
import { sandbox } from "./harness.ts";

for (const suffix of [".jsonl", ".draft.txt", ".outputs"]) {
  test(`failed Trash move of ${suffix} keeps the session intact and retryable`, () => {
    const box = sandbox();
    const home = process.env.QM_HOME;
    process.env.QM_HOME = box.home;
    const live = join(box.home, "sessions");
    const trash = join(box.home, "trash", "sessions");
    const id = "20261224-000000-abcdef";
    const file = (suffix: string) => join(live, id + suffix);
    const fail = () => { throw Object.assign(new Error("busy"), { code: "EBUSY" }); };
    const rm = fs.rmSync, rename = fs.renameSync;
    const removal = spyOn(fs, "rmSync").mockImplementation((path, options) => {
      if (String(path) === file(suffix)) fail();
      return rm(path, options);
    });
    const move = spyOn(fs, "renameSync").mockImplementation((from, to) => {
      if (String(from) === file(suffix)) fail();
      return rename(from, to);
    });
    try {
      fs.mkdirSync(file(".outputs"), { recursive: true });
      const parts = [".jsonl", ".draft.txt", join(".outputs", "detail.txt")];
      for (const part of parts) fs.writeFileSync(file(part), part);
      expect(() => deleteSession(id, { deferCollection: true })).toThrow("busy");
      expect(fs.readdirSync(trash)).toEqual([]);
      for (const part of parts) expect(fs.readFileSync(file(part), "utf8")).toBe(part);
      removal.mockRestore();
      move.mockRestore();
      deleteSession(id, { deferCollection: true });
      for (const part of parts) expect(fs.readFileSync(join(trash, id + part), "utf8")).toBe(part);
    } finally {
      removal.mockRestore();
      move.mockRestore();
      if (home === undefined) delete process.env.QM_HOME;
      else process.env.QM_HOME = home;
      box.cleanup();
    }
  });
}
