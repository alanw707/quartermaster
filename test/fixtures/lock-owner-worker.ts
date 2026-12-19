import { ownMark } from "../../src/running-mark.ts";
// Reports the owner this Worker would write into a lock it takes.
postMessage(ownMark());
