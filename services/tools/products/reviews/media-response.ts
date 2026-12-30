import type { ReviewImage } from "./domain.js";

/** Sends a picture or a video, or the one part of it that was asked for. Safari plays no video without that. */
export function mediaResponse(request: Request, { bytes, contentType }: ReviewImage, headers: Record<string, string>): Response {
  const all = { ...headers, "Content-Type": contentType, "Accept-Ranges": "bytes" }, size = bytes.length;
  const [, from = "", to = ""] = /^bytes=(\d*)-(\d*)$/i.exec(request.headers.get("range")?.trim() ?? "") ?? [];
  // Anything else than one range gets the whole file, which is always right.
  if ((!from && !to) || (from && to && Number(to) < Number(from))) return new Response(new Uint8Array(bytes), { headers: { ...all, "Content-Length": String(size) } });
  const start = from ? Number(from) : Math.max(0, size - Number(to)), end = from && to ? Math.min(Number(to), size - 1) : size - 1;
  if (start > end) return new Response(null, { status: 416, headers: { ...headers, "Content-Range": `bytes */${size}` } });
  return new Response(new Uint8Array(bytes.subarray(start, end + 1)), { status: 206, headers: { ...all, "Content-Range": `bytes ${start}-${end}/${size}`, "Content-Length": String(end - start + 1) } });
}
