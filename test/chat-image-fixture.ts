import { PNG } from "pngjs";

export const screenshot = PNG.sync.write(new PNG({ width: 1, height: 1 }));
