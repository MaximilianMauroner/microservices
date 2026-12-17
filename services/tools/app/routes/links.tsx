import { createFileRoute } from "@tanstack/react-router";
import { requireRouteSession } from "../../platform/auth/session.js";
import { AppShell } from "../../platform/ui/components/app-shell.js";
import { PageHeader } from "../../platform/ui/components/page-header.js";
import { getShortLinks } from "../../products/links/server-functions.js";
import { ShortLinksManager } from "../../products/links/ui.js";

export const Route = createFileRoute("/links")({
  beforeLoad: ({ location }) => requireRouteSession(location.href),
  loader: () => getShortLinks(),
  head: () => ({ meta: [{ title: "Short links — Mauroner Tools" }, { name: "robots", content: "noindex, nofollow" }] }),
  component: LinksPage
});

function LinksPage() {
  const { links, publicOrigin } = Route.useLoaderData();
  const visits = links.reduce((sum, link) => sum + link.clicks, 0);
  return <>
    <AppShell product="Short links" />
    <main id="main" className="tools-page">
      <PageHeader title="Short links" facts={`${links.length === 1 ? "1 link" : `${links.length} links`} · ${visits === 1 ? "1 visit" : `${visits} visits`} · ${publicOrigin.replace(/^https?:\/\//, "")}/s/…`} />
      <ShortLinksManager links={links} publicOrigin={publicOrigin} />
    </main>
  </>;
}
