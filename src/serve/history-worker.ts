import { executeHistory, type HistoryWork } from "./history-work.ts";

declare const self: Worker;
self.onmessage = ({ data }: MessageEvent<HistoryWork>) => {
  try { self.postMessage({ result: executeHistory(data) }); }
  catch { self.postMessage({ failed: true }); }
};
