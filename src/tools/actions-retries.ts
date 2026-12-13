/** Session-local evidence. No GitHub requests or credentials are needed here. */
export class ActionsRetries {
  private readonly failures = new Map<string, number>();

  check(command: string) {
    for (const [, id] of commands(command, "rerun")) {
      if ((this.failures.get(id!) ?? 0) >= 2) {
        throw new Error(this.advice(id!));
      }
    }
  }

  finished(command: string, code: number): string | undefined {
    if (code === 0) {
      // Require a separate successful inspection before another retry.
      for (const [, id, args] of commands(command, "view")) {
        if (/--log(?:-failed)?\b/i.test(args!)) this.failures.delete(id!);
      }
    }
    for (const [, id, args] of commands(command, "watch")) {
      if (!/--exit-status\b/i.test(args!)) continue;
      if (code === 0) {
        this.failures.delete(id!);
      } else {
        const count = (this.failures.get(id!) ?? 0) + 1;
        this.failures.set(id!, count);
        if (count >= 2) return this.advice(id!);
      }
    }
  }

  private advice(id: string) {
    return "Two watches failed for GitHub Actions run " + id +
      ". Inspect the failed steps with gh run view " + id +
      " --log-failed before retrying. Investigate the cause and retry only failed jobs if appropriate.";
  }
}

// Match ordinary shell invocations, including a retry followed by a redirected watch.
// This is a loop guard, not a shell parser or a permissions boundary.
function commands(command: string, verb: "rerun" | "watch" | "view") {
  return command.matchAll(new RegExp("(?:^|[;\\n&|])\\s*gh(?:\\.exe)?\\s+run\\s+" + verb + "\\s+(\\d+)\\b([^;\\n&|]*)", "gi"));
}
