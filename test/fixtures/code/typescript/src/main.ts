import { areaOf } from "./shapes";
import { totalArea } from "./totals";

const one = areaOf({ side: 2 });
const all = totalArea([{ side: 1 }, { side: 3 }]);

export const report = `one: ${one}, all: ${all}`;
