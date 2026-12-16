import { createFileRoute } from "@tanstack/react-router";
import { ToolsDirectory } from "../../products/dashboard/ui/tools-directory.js";
import { getDashboardData } from "../../products/dashboard/attention.js";
import { tools } from "../../platform/route-handlers.js";
import { faviconLink, favicons } from "../../platform/ui/favicons.js";
import { requireRouteSession } from "../../platform/auth/session.js";

export const Route = createFileRoute("/")({
  beforeLoad: ({ location }) => requireRouteSession(location.href),
  head: ({ loaderData }) => ({
    meta: [
      { title: "Mauroner Tools" },
      { name: "description", content: "Publishing, review, status, and operations tools." },
      { name: "theme-color", content: "#000000" },
      { property: "og:title", content: "Mauroner Tools" },
      { property: "og:description", content: "Publishing, review, status, and operations tools." },
      { property: "og:url", content: `${loaderData?.publicOrigin ?? ""}/` },
      { property: "og:type", content: "website" }
    ],
    links: [
      faviconLink(favicons.directory),
      ...(loaderData ? [{ rel: "canonical", href: `${loaderData.publicOrigin}/` }] : [])
    ]
  }),
  loader: () => getDashboardData(),
  component: ToolsDirectoryRoute,
  server: {
    handlers: {
      HEAD: tools
    }
  }
});

function ToolsDirectoryRoute() {
  const data = Route.useLoaderData();
  return <ToolsDirectory snapshot={data.snapshot} publicOrigin={data.publicOrigin} attention={data.attention} facts={data.facts} unavailable={data.unavailable} />;
}
