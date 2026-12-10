/** A fixture MCP server that cannot start: it says why on stderr and exits (ticket 08). */
console.error("fixture: the database is locked");
console.error("fixture: giving up");
process.exit(3);
