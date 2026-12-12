/** Offline fixture for the Inspector. No repository, network or model access. */
import { toolResultCosts } from "../src/inspect.ts";
import type { SessionEvent } from "../src/record.ts";

for (const size of [200, 2_000, 10_000]) {
  const events: SessionEvent[] = [];
  const add = (data: object) => events.push({ seq: events.length + 1, time: "2026-12-12T00:00:00Z", ...data } as SessionEvent);
  for (let index = 0; index < size; index++) {
    const toolCallId = String(index);
    add({ type: "tool_call", name: "read", arguments: { path: "sample/" + index % 500 + ".txt" }, toolCallId });
    add({ type: "tool_result", message: { role: "toolResult", toolCallId, toolName: "read", content: [{ type: "text", text: "x".repeat(250) }] } });
    add({ type: "request", index: index + 1 });
  }
  const times: number[] = [];
  const cpu = process.cpuUsage();
  for (let trial = 0; trial < 8; trial++) {
    const start = performance.now();
    const result = toolResultCosts(events);
    const ms = performance.now() - start;
    if (result.tools[0]?.sent !== (size * (size + 1)) / 2) throw Error("Incorrect request totals");
    if (trial > 0) times.push(Number(ms.toFixed(2)));
  }
  times.sort((a,b) => a - b);
  const used = process.cpuUsage(cpu);
  console.log(JSON.stringify({ size, medianMs: times[3], times, cpuMs: Math.round((used.user + used.system) / 1000), peakRSSKiB: process.resourceUsage().maxRSS }));
}
