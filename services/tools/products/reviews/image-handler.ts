import type { PlatformRouteInput } from "../../platform/route-handlers.js";

/** Serves an item's picture to the admin. The type was read from the bytes when the round was stored. */
export async function reviewImage({ context, params }: PlatformRouteInput) {
  const image = context.principal?.role === "admin" ? await context.runtime.reviews.image(params.roundId, params.itemId, params.pictureId) : undefined;
  if (!image) return new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store", "Content-Type": "text/plain; charset=utf-8" } });
  return new Response(new Uint8Array(image.bytes), { headers: { "Cache-Control": "private, no-store", "Content-Type": image.contentType, "Content-Security-Policy": "default-src 'none'; sandbox" } });
}
