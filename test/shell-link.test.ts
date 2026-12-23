import { afterEach, expect, test } from "bun:test";
import { join } from "node:path";
import type { FromHost } from "../src/shell-host.ts";
import { decoder, encode } from "../src/shell-link.ts";
import { sandbox, type Sandbox } from "./harness.ts";

/**
 * How qm reaches the process that starts its shells (docs/adr/0038). The tests that need the helper itself take
 * it from QM_SHELL_HELPER, the built quartermaster.exe, as the app's own workflow does; the others need none.
 */
const HELPER = process.env.QM_SHELL_HELPER;
let box: Sandbox | undefined;
afterEach(() => { box?.cleanup(); box = undefined; });

const message = (kind: number, id: number, body: Uint8Array) => {
  const bytes = Buffer.alloc(9 + body.length);
  bytes.writeUInt32LE(5 + body.length, 0);
  bytes.writeUInt8(kind, 4);
  bytes.writeUInt32LE(id, 5);
  bytes.set(body, 9);
  return bytes;
};
const number = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b; };

test("what the helper says is read whole however its bytes arrive", () => {
  const big = new Uint8Array(200_000).fill(7);
  const all = Buffer.concat([message(1, 9, number(4321)), message(3, 9, big), message(4, 9, Buffer.from("é")), message(3, 9, Buffer.alloc(0)), message(5, 9, number(3)), message(2, 10, Buffer.from("not found"))]);
  for (const piece of [1, 7, 4096, all.length]) {
    const heard: FromHost[] = [];
    const take = decoder((each) => heard.push(each));
    // One byte at a time over the large message would only be slow: from its middle, in larger pieces.
    for (let at = 0; at < all.length; ) { const size = at > 100 && at < 200_000 ? Math.max(piece, 5000) : piece; take(all.subarray(at, at + size)); at += size; }
    expect(heard.map((each) => ("chunk" in each && each.chunk ? each.chunk.length : each))).toEqual([
      { id: 9, started: 4321 }, 200_000, 2, { id: 9, pipe: "stdout" }, { id: 9, exited: 3 }, { id: 10, failed: "not found" }] as never);
  }
});

test("a start carries its folder, arguments and environment, and no unset variable", () => {
  const bytes = encode({ do: "start", id: 5, argv: ["pwsh", "-Command", "-"], cwd: "D:\\é", env: { A: "1", GONE: undefined, B: "" } });
  expect(bytes.readUInt32LE(0)).toBe(bytes.length - 4);
  expect([bytes.readUInt8(4), bytes.readUInt32LE(5)]).toEqual([1, 5]);
  const read: (string | number)[] = [];
  let at = 9;
  const take = () => { const n = bytes.readUInt32LE(at); at += 4; return n; };
  const text = () => { const n = take(); at += n; return bytes.toString("utf8", at - n, at); };
  read.push(text(), take(), text(), text(), text(), take(), text(), text(), text(), text());
  expect(read).toEqual(["D:\\é", 3, "pwsh", "-Command", "-", 2, "A", "1", "B", ""]);
  expect(at).toBe(bytes.length);
});

/** Runs `code` in a qm source process with `helper` as the helper, and gives what it printed. */
async function inProcess(helper: string, code: string): Promise<string> {
  box = sandbox();
  const file = join(box.work, "run.ts");
  const src = join(import.meta.dir, "..", "src").replaceAll("\\", "/");
  await Bun.write(file, `import { startProcess } from "${src}/shell-process.ts";
    const run = async (source: string) => { const p = await startProcess(["powershell", "-NoProfile", "-NonInteractive", "-Command", "-"], ${JSON.stringify(box.work)}, { ...process.env }); p.write(source + "\\nexit\\n", true); const text = (await new Response(p.stdout).text()).trim(); await p.exited; return text; };
    const helpers = async () => (await Bun.$\`powershell -NoProfile -Command \${"(Get-CimInstance Win32_Process -Filter \\"ParentProcessId=" + process.pid + "\\" | Where-Object { $_.Name -ne 'powershell.exe' -and $_.CommandLine -match 'shell-helper' }).ProcessId"}\`.text()).trim();
    ${code}`);
  const child = Bun.spawn([process.execPath, file], { cwd: box.work, env: { ...process.env, QM_SHELL_HELPER: helper }, stdout: "pipe", stderr: "pipe" });
  const [out, err] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  expect(err).toBe("");
  return out.trim().replace(/\r/g, "");
}

test.skipIf(process.platform !== "win32")("a helper that never answers is given up on: the command still runs, and the next does not wait for it", async () => {
  // Any program that is no helper, as one that security software has stopped looks from here.
  const out = await inProcess(join(process.env.SystemRoot ?? "C:\\Windows", "System32", "whoami.exe"), `
    console.log(await run("Write-Output first"));
    const at = performance.now();
    console.log(await run("Write-Output second"), performance.now() - at < 4000);`);
  expect(out).toBe("first\nsecond true");
}, 40_000);

test.skipIf(!HELPER)("the helper runs shells side by side, ends with qm, and when stopped leaves the next command to qm", async () => {
  const out = await inProcess(HELPER!, `
    console.log((await Promise.all([1, 2, 3].map((n) => run("Write-Output shell" + n)))).join(" "));
    const pid = await helpers();
    console.log("one helper", /^\\d+$/.test(pid));
    const cut = run("Start-Sleep 4").then(() => "ran on", (error) => error.message);
    await Bun.sleep(1500);
    process.kill(Number(pid), "SIGKILL");
    console.log(await cut);
    console.log(await run("Write-Output after"));
    await Bun.sleep(4000);
    console.log("helpers now", (await helpers()) || "none");`);
  expect(out).toBe("shell1 shell2 shell3\none helper true\nthe shell host ended\nafter\nhelpers now none");
}, 60_000);
