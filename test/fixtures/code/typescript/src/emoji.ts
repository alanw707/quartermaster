import { areaOf } from "./shapes";

// Two characters outside the Basic Multilingual Plane before the call: code point and UTF-16 columns differ here.
export const wide = ["😀😀", areaOf({ side: 1 })];
