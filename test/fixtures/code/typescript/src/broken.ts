// The deliberate type error the diagnostics test looks for: line 4, column 7.
import { areaOf } from "./shapes";

const label: string = areaOf({ side: 4 });

export { label };
