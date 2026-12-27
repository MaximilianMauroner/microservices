import { createFileRoute } from "@tanstack/react-router";
import { requireRouteSession } from "../../platform/auth/session.js";
import { AppShell } from "../../platform/ui/components/app-shell.js";
import { PageHeader } from "../../platform/ui/components/page-header.js";
import { getShortLinks } from "../../products/links/server-functions.js";
import { ShortLinksManager } from "../../products/links/ui.js";

export const Route = createFileRoute("/links")({
  // The Android app passes a shared address here to prefill a new link.
  validateSearch: (search: Record<string, unknown>): { url?: string } =>
    typeof search.url === "string" && /^https?:\/\//i.test(search.url) && search.url.length <= 2048 ? { url: search.url } : {},
  beforeLoad: ({ location }) => requireRouteSession(location.href),
  loader: () => getShortLinks(),
  head: () => ({ meta: [{ title: "Short links — Mauroner Tools" }, { name: "robots", content: "noindex, nofollow" }] }),
  component: LinksPage
});

function LinksPage() {
  const { links, publicOrigin } = Route.useLoaderData();
  const { url: sharedUrl } = Route.useSearch();
  const visits = links.reduce((sum, link) => sum + link.clicks, 0);
  return <>
    <AppShell product="Short links" />
    <main id="main" className="tools-page">
      <PageHeader title="Short links" facts={`${links.length === 1 ? "1 link" : `${links.length} links`} · ${visits === 1 ? "1 visit" : `${visits} visits`} · ${publicOrigin.replace(/^https?:\/\//, "")}/s/…`} />
      <ShortLinksManager key={sharedUrl ?? ""} links={links} publicOrigin={publicOrigin} sharedUrl={sharedUrl} />
    </main>
  </>;
}
