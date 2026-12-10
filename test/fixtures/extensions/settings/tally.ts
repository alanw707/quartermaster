// Settings' Extensions tab (ticket 11): two tools, each behind the lookup unless `tools.core` names it, and a command.
export default function tally(qm: any) {
  const counted = { content: [{ type: "text", text: "1" }], details: {} };
  qm.registerTool({
    name: "tally_count",
    label: "Count",
    description: "Count the lines of a file.",
    readOnly: true,
    parameters: qm.Type.Object({ path: qm.Type.String() }),
    execute: async () => counted,
  });
  qm.registerTool({
    name: "tally_reset",
    label: "Reset",
    description: "Reset the tally.",
    parameters: qm.Type.Object({}),
    execute: async () => counted,
  });
  qm.registerCommand("tally", { description: "Show the tally", argument: "[name]", run: () => "0" });
}
