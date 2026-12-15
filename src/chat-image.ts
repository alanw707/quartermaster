/**
 * Every image attachment limit and validation rule shared between the UI,
 * API routes, queue, and session runner.
 */
export const CHAT_IMAGE_TYPES = ["image/png", "image/jpeg"] as const;
export const MAX_CHAT_IMAGE_BYTES = 5 * 1024 * 1024;
export const MAX_CHAT_IMAGES = 5;
export type ChatImage = { type: "image"; mimeType: (typeof CHAT_IMAGE_TYPES)[number]; data: string };

export function isChatImage(value: unknown): value is ChatImage {
  if (!value || typeof value !== "object") return false;
  const { type, mimeType, data } = value as Partial<ChatImage>;
  if (type !== "image" || !mimeType || !CHAT_IMAGE_TYPES.includes(mimeType) || typeof data !== "string") return false;
  if (data.length === 0 || data.length % 4 !== 0 || data.length > Math.ceil(MAX_CHAT_IMAGE_BYTES / 3) * 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) return false;
  const padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
  if (data.length / 4 * 3 - padding > MAX_CHAT_IMAGE_BYTES) return false;
  // Check the file signature without decoding the entire attachment.
  const header = atob(data.slice(0, 12));
  return mimeType === "image/png" ? header.startsWith("\x89PNG\r\n\x1a\n") : header.startsWith("\xff\xd8\xff");
}

export function normalizeChatImages(image?: unknown, images?: unknown): ChatImage[] | undefined {
  if (images !== undefined) {
    if (!Array.isArray(images) || images.length > MAX_CHAT_IMAGES || !images.every(isChatImage)) return undefined;
    return images.map((item) => ({ type: "image", mimeType: item.mimeType, data: item.data }));
  }
  if (image !== undefined) {
    if (!isChatImage(image)) return undefined;
    return [{ type: "image", mimeType: image.mimeType, data: image.data }];
  }
  return [];
}

export function chatImageSrc(image: ChatImage): string {
  return `data:${image.mimeType};base64,${image.data}`;
}
