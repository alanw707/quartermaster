// An async factory, in JavaScript: the session starts only once it has finished.
export default async function later(qm) {
  await new Promise((resolve) => setTimeout(resolve, 20));
  qm.registerTool({
    name: "later_tool",
    label: "Later",
    description: "Registered after a wait.",
    parameters: qm.Type.Object({}),
    async execute() {
      return { content: [{ type: "text", text: "later" }], details: {} };
    },
  });
}
