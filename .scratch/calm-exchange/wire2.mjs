import {sub,add} from './sub.mjs';
sub('src/settings.ts','["default", "short", "file"] as const','["default", "short", "file", "compact"] as const');
const p='src/runner.ts';
sub(p,'import type { PromptProvenance }','import { CompactCalls, compactDefinition } from "./tools/compact.ts";\nimport type { PromptProvenance }');
sub(p,'  private readonly seen: SeenFiles;', '  private readonly seen: SeenFiles;\n  private readonly compact?: CompactCalls;');
sub(p,'    const handoffProjectFiles =',`    if (recorded ? recorded.tools.some(t => t.name === "edit" && t.parameters.properties?.range || t.name === "tasks" && t.parameters.properties?.statuses) : toolInterface === "compact") {
      const compact = this.compact = new CompactCalls(this.cwd, this.seen);
      this.tools = this.tools.map(tool => {
        const definition = recorded ? tool : compactDefinition(tool);
        if (tool.name !== "edit" && tool.name !== "tasks") return definition;
        return { ...definition, prepareArguments: (raw: unknown) => compact.expand(tool.name, raw) };
      });
    }
    const handoffProjectFiles =`);
sub(p,'        const call = { toolCallId: event.toolCallId, name: event.toolName, ...via, arguments: event.args,',`        let displayArgs = event.args;
        if (this.compact) {
          try { displayArgs = this.compact.expand(event.toolName, event.args); }
          catch { /* prepareArguments rejects invalid selectors as ordinary tool errors. */ }
        }
        const call = { toolCallId: event.toolCallId, name: event.toolName, ...via, arguments: displayArgs,`);
sub(p,'        return { ...shown, isError: full.isError };',`        if (this.compact && !changed && !full.isError) {
          const details = result.details as { fileSha256?: string; items?: { content: string }[] } | undefined;
          if (toolCall.name === "tasks" && details?.items) this.compact.rememberTasks(details.items);
          if (toolCall.name === "read" && details?.fileSha256 && (args.offset || args.limit)) {
            const text = textOf(shown.content);
            if (text === textOf(full.content) && text.length + 30 <= this.toolOutputCap) {
              const tagged = this.compact.rememberRead(args.path, details.fileSha256, text);
              return { ...shown, content: [{ type: "text", text: tagged }], isError: false };
            }
          }
        }
        return { ...shown, isError: full.isError };`);
sub('src/prompt-preview.ts','import ', 'import ');
