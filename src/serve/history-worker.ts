import { recordSizeFromRevision } from "../session-index.ts";
import { executeHistory, type HistoryWork } from "./history-work.ts";

declare const self: Worker;
self.onmessage = async ({ data }: MessageEvent<HistoryWork>) => {
  try { self.postMessage({ result: await executeHistory(data) }); }
  catch { self.postMessage({ failed: true }); }
  // Release transient parse buffers before another large projection starts.
  if (data.mode === "index" || data.mode === "warm" ||
      ("path" in data && data.mode !== "summary" && recordSizeFromRevision(data.revision) > 8 * 1024 * 1024)) Bun.gc(true);
};
