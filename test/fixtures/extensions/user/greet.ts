// A user extension: a read-only tool and a command with an argument.
export default function greet(qm: any) {
  qm.registerTool(
    {
      name: "greet",
      label: "Greet",
      description: "Greet someone by name.",
      parameters: qm.Type.Object({ name: qm.Type.String({ description: "Who to greet." }) }),
      readOnly: true,
      async execute(_id: string, { name }: { name: string }) {
        return { content: [{ type: "text", text: `Hello, ${name}! (greet v1)` }], details: {} };
      },
    },
  );
  qm.registerCommand("hello", {
    description: "Say hello (the greet extension)",
    argument: "<name>",
    run: (argument: string | undefined, { session }: any) => `Hello, ${argument ?? "you"}, from session ${session.id}.`,
  });
}
