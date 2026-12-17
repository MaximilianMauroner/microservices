import icon192 from "./assets/icon-192.png?url&no-inline";
import icon512 from "./assets/icon-512.png?url&no-inline";
import maskable from "./assets/icon-maskable-512.png?url&no-inline";
import appleTouchIcon from "./assets/apple-touch-icon.png?url&no-inline";

export { appleTouchIcon };
export const WATCH_MANIFEST_PATH = "/watch/manifest.webmanifest";

/**
 * Lets Watch Together be added to a home screen as its own app. Opening it returns to the last
 * room, and on Android, sharing a link to it from another app adds the video to that room.
 */
export function watchManifest() {
  return {
    name: "Watch Together",
    short_name: "Watch",
    description: "Watch videos in sync with someone far away, with chat and a video call.",
    id: "/watch",
    start_url: "/watch?resume=1",
    scope: "/watch",
    display: "standalone",
    orientation: "any",
    background_color: "#000000",
    theme_color: "#000000",
    icons: [
      { src: icon192, sizes: "192x192", type: "image/png", purpose: "any" },
      { src: icon512, sizes: "512x512", type: "image/png", purpose: "any" },
      { src: maskable, sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
    share_target: { action: "/watch", method: "GET", params: { title: "title", text: "text", url: "url" } },
  };
}

export function manifestResponse() {
  return new Response(JSON.stringify(watchManifest()), {
    headers: { "Content-Type": "application/manifest+json; charset=utf-8", "Cache-Control": "public, max-age=3600", "X-Content-Type-Options": "nosniff" },
  });
}
