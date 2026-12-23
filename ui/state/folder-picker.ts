/**
 * The system folder dialog, when the page runs in the desktop app: the Tauri
 * shell enables its dialog plugin's `open` for this page and nothing else
 * (app/src-tauri/capabilities/folder-picker.json). In a plain browser there
 * is no dialog, and the folder is typed or picked from the recent folders.
 */

type TauriInternals = { invoke(command: string, args?: Record<string, unknown>): Promise<unknown> };

export const tauri = (): TauriInternals | undefined => (globalThis as { __TAURI_INTERNALS__?: TauriInternals }).__TAURI_INTERNALS__;

/** Whether the system folder dialog can be shown (the page is in the desktop app). */
export function canPickFolder(): boolean {
  return typeof tauri()?.invoke === "function";
}

/** Show the system folder dialog; the folder chosen, or undefined when it was cancelled. */
export async function pickFolder(title: string, defaultPath?: string): Promise<string | undefined> {
  const picked = await tauri()!.invoke("plugin:dialog|open", {
    options: { directory: true, multiple: false, title, ...(defaultPath ? { defaultPath } : {}) },
  });
  return typeof picked === "string" && picked.length > 0 ? picked : undefined;
}
