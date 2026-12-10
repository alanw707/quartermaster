/**
 * The built-in extensions, bundled into `qm.exe` (ticket 01). Each is written
 * against the same API as a developer's extension and listed in
 * `session_start.extensions` with `layer: "builtin"`.
 */
import type { ExtensionFactory } from "../src/extensions.ts";
import example from "./example/index.ts";

/**
 * A built-in extension. Its recorded hash is of its factory's text as it runs
 * (`factory.toString()`): the bundler cannot also embed a file's source as
 * text beside its code, so the hash names the code in this build.
 */
export type BuiltinExtension = { name: string; factory: ExtensionFactory };

export const BUILTIN_EXTENSIONS: readonly BuiltinExtension[] = [{ name: "example", factory: example }];
