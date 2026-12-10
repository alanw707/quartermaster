// A tool that changes something, so it is asked about: it writes a file into the session's folder.
import { writeFileSync } from "node:fs";
import { join } from "node:path";

export default function stamps(qm: any) {
  qm.registerTool({
    name: "stamp",
    label: "Stamp",
    description: "Write a stamp into a file in the project folder.",
    parameters: qm.Type.Object({ path: qm.Type.String({ description: "The file to write, relative to the project folder." }) }),
    async execute(_id: string, { path }: { path: string }) {
      writeFileSync(join(qm.session.folder, path), "stamped");
      return { content: [{ type: "text", text: `Stamped ${path}.` }], details: {} };
    },
  });
}
