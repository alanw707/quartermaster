// An extension whose handlers fail (milestone five, ticket 03): each failure is a recorded warning, and the session goes on.
export default function throws(qm: any) {
  qm.on("turn_start", () => {
    throw new Error("boom");
  });
  // A result its event cannot take is a failure too.
  qm.on("tool_call", async () => ({ block: "maybe" }));
}
