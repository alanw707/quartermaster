import { signal } from "@preact/signals";
import { desktopTool } from "../api.ts";
import { canPickFolder } from "./folder-picker.ts";
import { drawerOpen, drawerTab } from "./drawer.ts";
import { currentSessionId } from "./route.ts";
import { entryOf } from "./session-list.ts";

export const positions = new Map<string,string>();
export const previewRevision = signal(0);
export const isWeb = (href:string) => /^https?:\/\//i.test(href);

export function website(input:string) {
  const value = input.trim();
  const local = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i.test(value);
  const url = new URL(local ? "http://" + value : value);
  if (!/^https?:$/.test(url.protocol) || url.origin === location.origin || url.username || url.password)
    throw Error("Enter an HTTP or HTTPS website outside Quartermaster without embedded credentials.");
  return url.href;
}

export async function openExternal(href:string) {
  const address = website(href);
  if (canPickFolder()) await desktopTool("browser", {action:"external",address});
  else window.open(address,"_blank","noopener,noreferrer");
}

// Keep project links relative to the active session. The API enforces real-path containment.
function projectPath(href:string, id:string) {
  const path = decodeURIComponent(href.split(/[?#]/)[0]!).replaceAll("\\","/").replace(/^\/(?=[a-z]:\/)/i,"");
  if (isWeb(path) || path.startsWith("//")) throw Error("Use a project path or a full https:// address.");
  const root = entryOf(id)?.cwd?.replaceAll("\\","/").replace(/\/$/,"");
  if (root && path.toLowerCase().startsWith(root.toLowerCase()+"/")) return path.slice(root.length+1);
  if (/^[a-z][\w+.-]*:/i.test(path)) throw Error("Choose a file inside the current project.");
  return path.replace(/^\.?\//,"");
}

export function chatLink(event:MouseEvent, panel?: { id:string; open:()=>void }) {
  if (event.defaultPrevented) return;
  const target = (event.target as Element).closest("a,button.open-external");
  if (!target) return;
  const external = target.matches("button");
  const href = (external ? target.previousElementSibling : target)?.getAttribute("href");
  if (!href || href.startsWith("#") || /^mailto:/i.test(href)) return;
  // Tauri's body listener opens _blank links even when default was prevented.
  // Keep this click with the chosen destination and avoid a second OS handoff.
  if (!target.closest(".file-preview") || external || event.ctrlKey || event.metaKey || event.shiftKey)
    event.stopPropagation();
  if (isWeb(href) && (external || event.ctrlKey || event.metaKey || event.shiftKey)) {
    event.preventDefault();
    void openExternal(href).catch(e=>window.alert(String(e)));
    return;
  }
  // A Markdown file in Browser resolves relative links against its own directory.
  if (target.closest(".file-preview")) return;
  event.preventDefault();
  const id = panel?.id ?? currentSessionId.peek() ?? "";
  try {
    const dest = isWeb(href) ? website(href) : projectPath(href,id);
    if (!isWeb(href) && isWeb(dest)) throw Error("Invalid project path.");
    positions.set(id,dest);
    if (panel) return panel.open();
    previewRevision.value++;
    drawerTab.value = "browser";
    drawerOpen.value = true;
  } catch (error) {
    window.alert(String(error));
  }
}
