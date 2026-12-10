/**
 * A fixture-sized example of a built-in extension, written against the same
 * API as the developer's own. It is off by default (`extensions.off` in the
 * built-in config lists it); a config that sets `extensions.off` without it
 * turns it on.
 */
import type { ExtensionApi } from "../../src/extensions.ts";

export default function example(qm: ExtensionApi): void {
  qm.registerCommand("example", {
    description: "Say which session this is (the example extension)",
    whileBusy: true,
    run: (_argument, { session }) => `Session ${session.id} runs ${session.model} in ${session.folder}.`,
  });
}
