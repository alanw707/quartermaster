/**
 * The claim that keeps one Handoff to one started session across processes
 * (ADR-0002's amendment). `startFromHandoff` checks for an earlier start and
 * writes `started_from` while it holds the claim, a file created only if it
 * does not exist, so a start in another process waits for it and then sees
 * that session.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claimPath, continueClaimPath, withContinueClaim, withHandoffClaim } from "../src/handoff-claim.ts";

let home: string;
let saved: string | undefined;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "qm-claim-"));
  saved = process.env.QM_HOME;
  process.env.QM_HOME = home;
});

afterEach(() => {
  if (saved === undefined) delete process.env.QM_HOME;
  else process.env.QM_HOME = saved;
  rmSync(home, { recursive: true, force: true });
});

/** A claim another process holds right now. */
function heldElsewhere(sessionId: string): string {
  const path = claimPath(sessionId);
  mkdirSync(join(home, "sessions"), { recursive: true });
  writeFileSync(path, "4242\n");
  return path;
}

test("the work runs while the claim is held, and the claim is gone afterwards", async () => {
  let seen = false;
  const result = await withHandoffClaim("s-old", () => {
    seen = existsSync(claimPath("s-old"));
    return "started";
  });
  expect(result).toBe("started");
  expect(seen).toBe(true);
  expect(existsSync(claimPath("s-old"))).toBe(false);
});

test("the claim is given back when the work throws", async () => {
  const failed = await withHandoffClaim("s-old", () => {
    throw new Error("refused");
  }).catch((error) => error);
  expect((failed as Error).message).toBe("refused");
  expect(existsSync(claimPath("s-old"))).toBe(false);
});

test("a claim held by another start makes this one wait, and the work runs once it is given back", async () => {
  const path = heldElsewhere("s-old");
  let ran = false;
  const waiting = withHandoffClaim("s-old", () => (ran = true));
  await Bun.sleep(150);
  expect(ran).toBe(false);
  rmSync(path);
  await waiting;
  expect(ran).toBe(true);
});

test("a claim left behind by a start that died is taken over once it is stale", async () => {
  const path = heldElsewhere("s-old");
  const old = new Date(Date.now() - 60_000);
  utimesSync(path, old, old);
  expect(await withHandoffClaim("s-old", () => "started")).toBe("started");
  expect(existsSync(path)).toBe(false);
});

test("a claim held for too long is reported, and the work does not run", async () => {
  heldElsewhere("s-old");
  let ran = false;
  const failed = await withHandoffClaim("s-old", () => (ran = true), { waitMs: 100 }).catch((error) => error);
  expect(ran).toBe(false);
  expect((failed as Error).message).toContain("another start from the Handoff of session s-old is under way");
});

test("claims for different Handoffs do not wait for each other", async () => {
  heldElsewhere("s-other");
  expect(await withHandoffClaim("s-old", () => "started", { waitMs: 100 })).toBe("started");
});

test("continuing a session takes its own claim, which holds off a second continue the same way", async () => {
  // A Handoff start's claim does not hold off a continue of the same session...
  heldElsewhere("s-old");
  expect(await withContinueClaim("s-old", () => existsSync(continueClaimPath("s-old")), { waitMs: 100 })).toBe(true);
  expect(existsSync(continueClaimPath("s-old"))).toBe(false);
  // ...but another continue's does, until it is given back.
  writeFileSync(continueClaimPath("s-old"), "4242\n");
  const failed = await withContinueClaim("s-old", () => "continued", { waitMs: 100 }).catch((error) => error);
  expect((failed as Error).message).toBe("another continue of session s-old is under way; try again in a moment");
});

// Windows refuses to create a file that another process is still removing (EPERM).
test("processes taking the same claim over and over all get it, none fails", async () => {
  const script = join(home, "contend.ts");
  const module = join(import.meta.dir, "..", "src", "handoff-claim.ts").replaceAll("\\", "/");
  writeFileSync(
    script,
    `import { withHandoffClaim } from "${module}";\n` +
      `for (const end = Date.now() + 1500; Date.now() < end; ) await withHandoffClaim("s-old", () => {});\n`,
  );
  const runs = Array.from({ length: 4 }, () => Bun.spawn([process.execPath, script], { env: { ...process.env, QM_HOME: home }, stderr: "pipe" }));
  const failures = await Promise.all(runs.map(async (run) => ((await run.exited) === 0 ? "" : await new Response(run.stderr).text())));
  expect(failures.filter(Boolean)).toEqual([]);
}, 20_000);
