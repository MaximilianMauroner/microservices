import { Outlet, createFileRoute } from "@tanstack/react-router";
import { faviconLink, favicons } from "../../platform/ui/favicons.js";

export const Route = createFileRoute("/watch")({
  ssr: false,
  head: () => ({
    meta: [
      { title: "Watch Together" },
      { name: "description", content: "Queue videos and watch them in sync with everyone who has the link." },
      { name: "robots", content: "noindex, nofollow" },
    ],
    links: [faviconLink(favicons.watch)],
  }),
  component: Outlet,
});
