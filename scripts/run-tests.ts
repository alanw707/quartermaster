export function testOptions(env: NodeJS.ProcessEnv, platform: NodeJS.Platform) {
  const windows = platform === "win32";
  return {
    // Git fixtures must not inherit personal hooks. Bun on Windows needs this before preload.
    env: { ...env, GIT_CONFIG_GLOBAL: env.GIT_CONFIG_GLOBAL ?? (windows ? "NUL" : "/dev/null") },
    // Concurrent Git and browser fixtures can exhaust their timeouts on Windows.
    parallel: env.CI ? 3 : windows ? 1 : 6,
  };
}

export async function runTests(args: string[]): Promise<number> {
  const { env, parallel } = testOptions(process.env, process.platform);
  const defaults = args.some(arg => arg.startsWith("--parallel")) ? [] : [`--parallel=${parallel}`];
  return Bun.spawn([process.execPath, "test", "--timeout", "30000", ...defaults, ...args],
    { env, stdout: "inherit", stderr: "inherit", stdin: "inherit" }).exited;
}

if (import.meta.main) process.exitCode = await runTests(Bun.argv.slice(2));
