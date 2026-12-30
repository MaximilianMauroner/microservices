import type { PlatformRouteInput } from "../../platform/route-handlers.js";
import { mediaResponse } from "./media-response.js";

/** Serves an item's picture or video to the admin. The type was read from the bytes when the round was stored. */
export async function reviewImage({ request, context, params }: PlatformRouteInput) {
  const image = context.principal?.role === "admin" ? await context.runtime.reviews.image(params.roundId, params.itemId, params.pictureId) : undefined;
  if (!image) return new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store", "Content-Type": "text/plain; charset=utf-8" } });
  return mediaResponse(request, image, { "Cache-Control": "private, no-store", "Content-Security-Policy": "default-src 'none'; sandbox" });
}
