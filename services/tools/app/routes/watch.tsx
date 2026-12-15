import { Outlet, createFileRoute } from "@tanstack/react-router";
import { faviconLink, favicons } from "../../platform/ui/favicons.js";
import { appleTouchIcon, WATCH_MANIFEST_PATH } from "../../products/watch/manifest.js";

export const Route = createFileRoute("/watch")({
  ssr: false,
  head: () => ({
    meta: [
      { title: "Watch Together" },
      { name: "description", content: "Queue videos and watch them in sync with everyone who has the link." },
      { name: "robots", content: "noindex, nofollow" },
      // Added to a home screen it opens as its own app, edge to edge, under a black status bar.
      { name: "theme-color", content: "#000000" },
      { name: "mobile-web-app-capable", content: "yes" },
      { name: "apple-mobile-web-app-capable", content: "yes" },
      { name: "apple-mobile-web-app-title", content: "Watch" },
      { name: "apple-mobile-web-app-status-bar-style", content: "black" },
    ],
    links: [faviconLink(favicons.watch), { rel: "manifest", href: WATCH_MANIFEST_PATH }, { rel: "apple-touch-icon", href: appleTouchIcon }],
  }),
  component: Outlet,
});
