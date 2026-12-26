import {add,sub} from './sub.mjs';
const p='test/memory-integrity.test.ts';
add(p,`
test("copying a reviewed file to a different path does not copy its local verification", () => {
  const original = note("original");
  verify("original");
  writeFileSync(join(folder, "other.md"), readFileSync(original));
  expect(memory().selectStartup(now).recorded.pinned.map(m => m.id)).toEqual(["original"]);
});

test("integrity withholds project notes when the user memory folder cannot be inspected", () => {
  note("quokka");
  verify("quokka");
  const user = join(root, "home", "memory");
  rmSync(user, { recursive: true });
  writeFileSync(user, "not a memory directory");
  const blocked = memory();
  expect(blocked.selectStartup(now).text).toBe("");
  expect(blocked.recall("quokka deployment checklist", now)).toBeUndefined();
  expect(blocked.notices.length).toBeGreaterThan(0);
});
`);
