/**
 * A model reply rendered as markdown. markdown-it with raw HTML off: a tag in
 * the text is shown as text, never parsed, so a reply cannot inject markup or
 * script. Links it validates (no `javascript:`, `vbscript:`, `file:` or
 * non-image `data:`) open on demand in Browser or externally. Images are not rendered at all,
 * so a reply cannot make the page fetch anything; `![alt](url)` shows as "!"
 * and a link to the image.
 * Code blocks are highlighted by ../highlight.ts.
 */
import {chatLink, isWeb} from "../state/preview.ts";
import MarkdownIt from "markdown-it";
import { useLayoutEffect, useMemo, useRef } from "preact/hooks";
import { highlight, languagesLoaded } from "../highlight.ts";
import { settledMarkdown } from "../state/streaming-markdown.ts";

function renderer(decorate: boolean) {
  const md = new MarkdownIt({
    html: false,
    linkify: true,
    typographer: false,
    // The code is escaped by highlight.js; markdown-it escapes it itself when this returns "".
    highlight: (code, fence) => decorate ? highlight(code, fence) ?? "" : "",
  }).disable("image");

  md.linkify.set({fuzzyLink:false, fuzzyEmail:false, fuzzyIP:false});
  // Preserve a safe fallback target. Only a deliberate click opens a preview.
  md.renderer.rules.link_close = (tokens,i) => {
    for (let j=i-1;j>=0;j--) {
      const token = tokens[j]!;
      if (token.type!=="link_open") continue;
      const href = String(token.attrGet("href") ?? "");
      if (isWeb(href)) {
        const label = md.utils.escapeHtml("Open in external browser · "+href);
        return `</a><button type="button" class="open-external" title="${label}" aria-label="${label}">↗</button>`;
      }
      break;
    }
    return "</a>";
  };
  const renderLink = md.renderer.rules.link_open ?? ((tokens, i, options, _env, self) => self.renderToken(tokens, i, options));
  md.renderer.rules.link_open = (tokens, i, options, env, self) => {
    const token = tokens[i]!;
    const href = String(token.attrGet("href") ?? "");
    if (!token.attrGet("title") && !href.startsWith("#") && !href.startsWith("mailto:"))
      token.attrSet("title","Open in Browser panel · "+href);
    token.attrSet("target", "_blank");
    tokens[i]!.attrSet("rel", "noopener noreferrer");
    return renderLink(tokens, i, options, env, self);
  };

  return md;
}
const md = renderer(true);
const live = renderer(false);

/** `text` as HTML: markdown-it's output, with raw HTML disabled. */
export function renderMarkdown(text: string): string {
  return md.render(text);
}

// Keep the reader's scroll position and selection in the growing block.
// Only reuse elements with the same tag and attributes, including link targets.
function updateChildren(parent: Element, rendered: DocumentFragment | Element) {
  let old = parent.firstChild;
  let next = rendered.firstChild;
  while (old && next) {
    if (!old.isEqualNode(next)) {
      if (old instanceof Text && next.nodeType === Node.TEXT_NODE && next.textContent!.startsWith(old.data)) {
        old.appendData(next.textContent!.slice(old.length));
      } else if (old instanceof Element && next.nodeType === Node.ELEMENT_NODE &&
          old.cloneNode(false).isEqualNode(next.cloneNode(false))) {
        // Keep the scroller, but insert a highlighted code subtree as one
        // node. Moving thousands of spans individually stalls the last frame.
        if (parent.localName === "pre" && (next as Element).childElementCount > 0) break;
        updateChildren(old, next as Element);
      } else {
        break;
      }
    }
    old = old.nextSibling;
    next = next.nextSibling;
  }
  if (!old && !next) return;
  const restore = old ? rememberSelection(parent) : undefined;
  while (old) {
    const rest = old.nextSibling;
    old.remove();
    old = rest;
  }
  if (next && !next.nextSibling) {
    parent.append(next);
  } else if (next) {
    const tail = document.createRange();
    tail.selectNodeContents(rendered);
    tail.setStartBefore(next);
    parent.append(tail.extractContents());
  }
  restore?.();
}

// Highlighting can split one text node into many. Only remap endpoints whose
// preceding text is unchanged. Keep backwards and cross-block selections.
function rememberSelection(parent: Element) {
  const selection = document.getSelection();
  if (!selection || selection.isCollapsed ||
      !(parent.contains(selection.anchorNode) || parent.contains(selection.focusNode))) return;
  function endpoint(node: Node, offset: number) {
    if (!parent.contains(node)) return () => ({ node, offset });
    const range = document.createRange();
    range.selectNodeContents(parent);
    range.setEnd(node, offset);
    const prefix = range.toString();
    return () => {
      if (!parent.textContent?.startsWith(prefix)) return;
      const walker = document.createTreeWalker(parent, NodeFilter.SHOW_TEXT);
      let remaining = prefix.length;
      for (let text = walker.nextNode(); text; text = walker.nextNode()) {
        const length = (text as Text).length;
        if (remaining <= length) return { node: text, offset: remaining };
        remaining -= length;
      }
    };
  }
  const anchor = endpoint(selection.anchorNode!, selection.anchorOffset);
  const focus = endpoint(selection.focusNode!, selection.focusOffset);
  return () => {
    const a = anchor();
    const f = focus();
    if (a && f) selection.setBaseAndExtent(a.node, a.offset, f.node, f.offset);
  };
}

/** `streaming`: the text is still arriving, so an unfinished last block is held back (streaming-markdown.ts). */
export function Markdown({ text, streaming = false }: { text: string; streaming?: boolean }) {
  // Read so that a language arriving renders the reply again, highlighted.
  const loaded = streaming ? 0 : languagesLoaded.value;
  const html = useMemo(() => streaming ? live.render(settledMarkdown(text)) : renderMarkdown(text), [text, streaming, loaded]);
  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const target = root.current!;
    // Both renderers disable raw HTML and embedded images. Keep unchanged blocks
    // in the document so selecting earlier text survives a growing reply.
    if (!target.firstChild) {
      target.innerHTML = html;
      return;
    }
    const template = document.createElement("template");
    template.innerHTML = html;
    updateChildren(target, template.content);
  }, [html]);
  return <div class="markdown" onClick={chatLink} data-streaming={streaming || undefined} ref={root} />;
}
