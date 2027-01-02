/** A local request only opens a picker. Names never authorize an action. */
export type JobIntent = { kind: "manage" | "stop" | "message"; query: string; message?: string };

export function jobIntent(text: string): JobIntent | undefined {
  const line = text.trim().replace(/^(?:(?:can|could|would) you |please )+/i, "");
  if (/^(?:manage (?:jobs|workers|tasks)|\/jobs)$/i.test(line)) return { kind: "manage", query: "" };
  const tell = /^(?:tell|message|steer) (?:the )?(?:worker|job|agent) (.+?):\s*([\s\S]+)$/i.exec(line);
  if (tell) return { kind: "message", query: tell[1]!, message: tell[2]!.trim() };
  const stop = /^(?:stop|cancel|end|\/stop)(?:\s+(.*?))?[?!.]*$/i.exec(line);
  if (!stop || /[\r\n;]/.test(line)) return;
  const target = (stop[1] ?? "").replace(/^the /i, "");
  if (
    target &&
    !/^\/stop\b/i.test(line) &&
    !/\b(?:jobs?|tasks?|commands?|workers?|subagents?|agents?)\b/i.test(target)
  )
    return;
  return {
    kind: "stop",
    query: target
      .replace(/^(?:job|task|command|worker|subagent|agent)s?(?:\s+|$)/i, "")
      .replace(/\s+(?:job|task|command|worker|subagent|agent)s?$/i, "")
      .trim(),
  };
}

export function matchesJob(query: string, title: string, project: string) {
  const words = (value: string) => value.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const haystack = new Set(words(title + " " + project));
  return words(query).every((word) => haystack.has(word));
}
