import { setDefaultTimeout } from "bun:test";

// Most tests spawn qm (and often a fake provider and a core); under load, or against the
// compiled executable (test:exe), that can pass Bun's 5-second default. 30 seconds, as the
// tests that give their own timeout do.
setDefaultTimeout(30_000);
