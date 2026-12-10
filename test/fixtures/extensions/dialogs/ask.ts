// An extension that asks each kind of dialog (milestone five, ticket 04): from a command, and from a tool during a turn.
export default function ask(qm: any) {
  qm.registerCommand("ask", {
    description: "Ask each kind of dialog",
    async run() {
      qm.ui.notify("Three questions follow.", "info");
      const sure = await qm.ui.confirm("Go ahead?", "Three questions follow.");
      const colour = await qm.ui.select("Pick a colour", ["red", "green", "blue"]);
      const name = await qm.ui.input("Your name", "a name");
      return `confirm=${String(sure)} select=${String(colour)} input=${String(name)}`;
    },
  });
  qm.registerTool({
    name: "check",
    label: "Check",
    description: "Ask the developer to confirm.",
    parameters: qm.Type.Object({}),
    readOnly: true,
    async execute() {
      const sure = await qm.ui.confirm("Carry on?");
      return { content: [{ type: "text", text: `confirmed: ${String(sure)}` }], details: {} };
    },
  });
}
