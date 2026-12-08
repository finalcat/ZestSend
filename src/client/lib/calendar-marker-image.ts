import { CHAT_IMAGE_MIME_TYPES } from "../../shared/chat-image-limits";
import { CALENDAR_MARKER_IMAGE_MAX_BYTES, CALENDAR_MARKER_IMAGE_SIZE } from "../../shared/room-calendar-protocol";
import { CHAT_IMAGE_MAX_FRAME_PIXELS, CHAT_IMAGE_MAX_SOURCE_EDGE, ImageInspectionError, inspectChatImage } from "./chat-image-inspection";

export const CALENDAR_MARKER_IMAGE_ACCEPT = CHAT_IMAGE_MIME_TYPES.join(",");
const MAX_SOURCE_BYTES = 8 * 1024 * 1024;

export class CalendarMarkerImageError extends Error {
  constructor(readonly code: "unsupported" | "too-large" | "invalid") {
    super(code);
    this.name = "CalendarMarkerImageError";
  }
}

async function decodeMarkerImage(file: File): Promise<{ image: CanvasImageSource; width: number; height: number; close(): void }> {
  if (typeof createImageBitmap === "function") {
    const bitmap = await createImageBitmap(file);
    return { image: bitmap, width: bitmap.width, height: bitmap.height, close: () => bitmap.close() };
  }

  const url = URL.createObjectURL(file);
  const image = new Image();
  image.src = url;
  try {
    await image.decode();
    return { image, width: image.naturalWidth, height: image.naturalHeight, close: () => URL.revokeObjectURL(url) };
  } catch (error) {
    URL.revokeObjectURL(url);
    throw error;
  }
}

export async function prepareCalendarMarkerImage(file: File, signal: AbortSignal): Promise<string> {
  if (!CHAT_IMAGE_MIME_TYPES.some((type) => type === file.type)) throw new CalendarMarkerImageError("unsupported");
  if (file.size > MAX_SOURCE_BYTES) throw new CalendarMarkerImageError("too-large");

  const size = CALENDAR_MARKER_IMAGE_SIZE;
  const canvas = document.createElement("canvas");
  let source: Awaited<ReturnType<typeof decodeMarkerImage>> | undefined;
  try {
    await inspectChatImage(file, signal);
    source = await decodeMarkerImage(file);
    signal.throwIfAborted();
    const { width, height } = source;
    if (!width || !height) throw new CalendarMarkerImageError("invalid");
    if (Math.max(width, height) > CHAT_IMAGE_MAX_SOURCE_EDGE || width * height > CHAT_IMAGE_MAX_FRAME_PIXELS) {
      throw new CalendarMarkerImageError("too-large");
    }

    canvas.width = size;
    canvas.height = size;
    const context = canvas.getContext("2d", { alpha: true });
    if (!context) throw new CalendarMarkerImageError("invalid");
    const scale = size / Math.max(width, height);
    const drawnWidth = Math.max(1, Math.round(width * scale));
    const drawnHeight = Math.max(1, Math.round(height * scale));
    context.imageSmoothingQuality = "high";
    context.drawImage(source.image, Math.floor((size - drawnWidth) / 2), Math.floor((size - drawnHeight) / 2), drawnWidth, drawnHeight);
    const png = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
    signal.throwIfAborted();
    if (png?.type !== "image/png" || !png.size) throw new CalendarMarkerImageError("invalid");
    if (png.size > CALENDAR_MARKER_IMAGE_MAX_BYTES) throw new CalendarMarkerImageError("too-large");

    const bytes = new Uint8Array(await png.arrayBuffer());
    signal.throwIfAborted();
    return btoa(String.fromCharCode(...bytes));
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof CalendarMarkerImageError) throw error;
    throw new CalendarMarkerImageError(error instanceof ImageInspectionError && error.limited ? "too-large" : "invalid");
  } finally {
    source?.close();
    canvas.width = 0;
    canvas.height = 0;
  }
}
