import { Type, type Static } from "@mariozechner/pi-ai";
import type { UndescribedTool } from "./tools/index.ts";

const parameters = Type.Object({
  action: Type.Union([Type.Literal("list"), Type.Literal("send"), Type.Literal("report")]),
  steer: Type.Optional(Type.Boolean()),
  target: Type.Optional(Type.String()),
  message: Type.Optional(Type.String({ maxLength: 4000 })),
});
export type Coordinate = (request: Static<typeof parameters>, signal?: AbortSignal) => Promise<string>;

export function coordinateTool(run?: Coordinate): UndescribedTool<typeof parameters> {
  return {
    name: "coordinate", label: "Coordinate sessions", parameters,
    // No filesystem access. The desktop confirms each transfer, even in automatic mode.
    readOnly: true,
    async execute(_id, args, signal) {
      if (!run) throw Error("Only available in the desktop app.");
      const text = await run(args, signal);
      return { content: [{ type: "text", text }], details: {} };
    },
  };
}
