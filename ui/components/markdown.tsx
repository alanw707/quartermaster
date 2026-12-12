/**
 * A model reply rendered as markdown. markdown-it with raw HTML off: a tag in
 * the text is shown as text, never parsed, so a reply cannot inject markup or
 * script. Links it validates (no `javascript:`, `vbscript:`, `file:` or
 * non-image `data:`) open outside the page. Images are not rendered at all,
 * so a reply cannot make the page fetch anything; `![alt](url)` shows as "!"
 * and a link to the image.
 * Code blocks are highlighted by ../highlight.ts.
 */
import MarkdownIt from "markdown-it";
import { useMemo } from "preact/hooks";
import { highlight, languagesLoaded } from "../highlight.ts";
import { settledMarkdown } from "../state/streaming-markdown.ts";

const md = new MarkdownIt({
  html: false,
  linkify: false,
  typographer: false,
  // The code is escaped by highlight.js; markdown-it escapes it itself when this returns "".
  highlight: (code, fence) => highlight(code, fence) ?? "",
}).disable("image");

// Every link leaves the page: the app's window must never navigate away from it.
const renderLink = md.renderer.rules.link_open ?? ((tokens, i, options, _env, self) => self.renderToken(tokens, i, options));
md.renderer.rules.link_open = (tokens, i, options, env, self) => {
  tokens[i]!.attrSet("target", "_blank");
  tokens[i]!.attrSet("rel", "noopener noreferrer");
  return renderLink(tokens, i, options, env, self);
};

/** `text` as HTML: markdown-it's output, with raw HTML disabled. */
export function renderMarkdown(text: string): string {
  return md.render(text);
}

/** `streaming`: the text is still arriving, so an unfinished last block is held back (streaming-markdown.ts). */
export function Markdown({ text, streaming = false }: { text: string; streaming?: boolean }) {
  // Read so that a language arriving renders the reply again, highlighted.
  const loaded = languagesLoaded.value;
  const html = useMemo(() => renderMarkdown(streaming ? settledMarkdown(text) : text), [text, streaming, loaded]);
  // Safe as inner HTML: markdown-it with `html: false` escapes every tag in the text.
  return <div class="markdown" dangerouslySetInnerHTML={{ __html: html }} />;
}
