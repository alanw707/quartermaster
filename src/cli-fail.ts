/** The command line's way out: the message on stderr after `qm: `, then exit 1. */
export function fail(message: string): never {
  console.error(`qm: ${message}`);
  process.exit(1);
}

