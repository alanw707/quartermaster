// The folder form: <name>/index.ts, with a helper beside it.
import { word } from "./word.ts";

export default function folder(qm: any) {
  qm.registerCommand("folder", { description: "From a folder extension", whileBusy: true, run: () => word });
}
