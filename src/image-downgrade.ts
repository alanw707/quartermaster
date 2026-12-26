import type { ImageContent, TextContent } from "@mariozechner/pi-ai";

/**
 * Match Pi's transformMessages for text-only models: one notice per run of
 * images, unless the preceding text block already says the same thing.
 * Copilot needs this before Pi builds its vision header from the context.
 * The rebuild check applies it to the original, unmodified record instead.
 */
export function downgradeImages(content: (TextContent | ImageContent)[], role: "user" | "toolResult"): (TextContent | ImageContent)[] {
  if (!content.some(part => part?.type === "image")) return content;
  const placeholder = role === "user" ? "(image omitted: model does not support images)" : "(tool image omitted: model does not support images)";
  const result: (TextContent | ImageContent)[] = [];
  let previousWasPlaceholder = false;
  for (const part of content) {
    if (part?.type === "image") {
      if (!previousWasPlaceholder) result.push({ type: "text", text: placeholder });
      previousWasPlaceholder = true;
    } else {
      result.push(part);
      previousWasPlaceholder = part?.type === "text" && part.text === placeholder;
    }
  }
  return result;
}
