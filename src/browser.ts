/**
 * Open an address in the developer's own browser, for a sign-in (`qm login
 * codex`, and the app's Providers screen through `qm serve`). Never when
 * QM_NO_BROWSER is set, as under tests. True when a browser was asked to open
 * it; the address is shown either way, so a failure costs nothing.
 */
export function openInBrowser(url: string): boolean {
  if (process.env.QM_NO_BROWSER) return false;
  if (!/^https?:\/\//i.test(url)) return false;
  const command =
    process.platform === "win32"
      ? ["rundll32", "url.dll,FileProtocolHandler", url]
      : process.platform === "darwin"
        ? ["open", url]
        : ["xdg-open", url];
  try {
    Bun.spawn(command, { stdin: "ignore", stdout: "ignore", stderr: "ignore" });
    return true;
  } catch {
    return false;
  }
}
