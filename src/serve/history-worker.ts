import { LARGE_RECORD_BYTES, parseRevision } from "../session-index.ts";
import { executeHistory, type HistoryWork } from "./history-work.ts";

declare const self: Worker;
self.onmessage = async ({ data }: MessageEvent<HistoryWork>) => {
  try { self.postMessage({ result: await executeHistory(data) }); }
  catch { self.postMessage({ failed: true }); }
  // Release transient parse buffers before another large projection starts.
  if (data.mode === "index" || data.mode === "warm" ||
      ("path" in data && data.mode !== "summary" && parseRevision(data.revision).size > LARGE_RECORD_BYTES)) Bun.gc(true);
};
