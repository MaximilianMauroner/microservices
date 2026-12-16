import { Outlet, createFileRoute } from "@tanstack/react-router";
import { faviconLink, favicons } from "../../platform/ui/favicons.js";
import { requireProductSession } from "../../platform/auth/session.js";

export const Route = createFileRoute("/publisher")({
  beforeLoad: ({ location }) => requireProductSession(location.href, "publisher"),
  head: () => ({
    meta: [
      { title: "Publisher — Mauroner Tools" },
      { name: "description", content: "Publish and maintain shared artifacts." },
      { name: "robots", content: "noindex, nofollow" }
    ],
    links: [faviconLink(favicons.publisher)]
  }),
  component: Outlet
});
