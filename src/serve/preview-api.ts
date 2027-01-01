import { realpath, readdir, stat } from "node:fs/promises";
import { extname, isAbsolute, relative, resolve, sep } from "node:path";
import { ApiError, json, type Router } from "./router.ts";
import { openRecord } from "./sessions-api.ts";

const formats = new Map(Object.entries({
  ".html": "text/plain", ".htm": "text/plain",
  ".md": "text/markdown", ".markdown": "text/markdown", ".mdx": "text/markdown", ".txt": "text/plain",
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif",
  ".webp": "image/webp", ".avif": "image/avif", ".bmp": "image/bmp", ".svg": "image/svg+xml",
  ".mp4": "video/mp4", ".webm": "video/webm", ".mov": "video/quicktime", ".m4v": "video/mp4",
  ".mp3": "audio/mpeg", ".wav": "audio/wav", ".ogg": "audio/ogg",
}));
const format = (path: string) => formats.get(extname(path).toLowerCase());

/** Authenticated project reads. No arbitrary root, raw HTML or server-side URL fetch. */
export function addPreviewRoutes(router: Router) {
  router.get("/api/sessions/:id/preview", async ({ params, url }) => {
    const { session } = await openRecord(params.id!, undefined, "meta");
    const path = url.searchParams.get("path") ?? "";
    if (!session.cwd || !isAbsolute(session.cwd)) throw new ApiError(404, "No project folder for this conversation.");
    if (isAbsolute(path) || /[:\\\0]/.test(path) || path.split("/").some(p => p === ".." || p === ".git")) {
      throw new ApiError(400, "Choose a file inside this project.");
    }
    try {
      const root = await realpath(session.cwd);
      const target = await realpath(resolve(root, path));
      const inside = relative(root, target);
      if (inside === ".." || inside.startsWith(".." + sep) || isAbsolute(inside) || inside.split(sep).some(p => p.toLowerCase() === ".git"))
        throw new ApiError(403, "This link leads outside the project.");
      const info = await stat(target);
      if (info.isDirectory()) {
        const entries = (await readdir(target, { withFileTypes: true }))
          .filter(e => e.name !== ".git" && (e.isDirectory() || (e.isFile() && format(e.name))))
          .map(e => ({ name: e.name, kind: e.isDirectory() ? "folder" : format(e.name)!.split("/")[0] }))
          .sort((a,b) => Number(b.kind === "folder") - Number(a.kind === "folder") || a.name.localeCompare(b.name, undefined, {numeric:true}));
        return json({ entries });
      }
      const type = format(target);
      if (!info.isFile() || !type || type !== format(path)) throw new ApiError(415, "Choose HTML, Markdown, text, an image, audio or video.");
      if (info.size > (type.startsWith("text/") ? 4 : 512) * 1024 ** 2) throw new ApiError(413, "This file exceeds the preview limit (4 MB text, 512 MB media).");
      return new Response(Bun.file(target), { headers: { "content-type": type, "cache-control":"no-store", "x-content-type-options":"nosniff", "content-security-policy":"default-src 'none'; sandbox" } });
    } catch (error) {
      if (error instanceof ApiError) throw error;
      throw new ApiError(404, "This folder or file is unavailable. Check that the project still exists.");
    }
  });
}
