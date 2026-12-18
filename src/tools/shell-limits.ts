/**
 * The shell tool's timeouts, apart from the tool itself, so permissions can
 * name them without loading Pi's schema types and the shell runner.
 */

/** Seconds a command may run when the call names no timeout. */
export const DEFAULT_SHELL_TIMEOUT = 120;
/** The longest timeout a call may ask for, in seconds. */
export const MAX_SHELL_TIMEOUT = 3600;
