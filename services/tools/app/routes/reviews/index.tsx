import { createFileRoute } from "@tanstack/react-router";
import { requireRouteSession } from "../../../platform/auth/session.js";
import { AppShell } from "../../../platform/ui/components/app-shell.js";
import { ReviewFeed } from "../../../products/reviews/feed.js";
import { isFolder, type Folder } from "../../../products/reviews/inbox.js";
import { getReviewFeed } from "../../../products/reviews/server-functions.js";

export const Route = createFileRoute("/reviews/")({
  validateSearch: (search: Record<string, unknown>): { folder?: Folder } => isFolder(search.folder) && search.folder !== "inbox" ? { folder: search.folder } : {},
  beforeLoad: ({ location }) => requireRouteSession(location.href),
  loader: () => getReviewFeed(),
  head: () => ({ meta: [{ title: "Reviews — Mauroner Tools" }] }),
  component: ReviewsPage
});

function ReviewsPage() {
  const { folder = "inbox" } = Route.useSearch();
  return <>
    <AppShell product="Reviews" />
    <main id="main" className="tools-page pt-0!">
      <ReviewFeed feed={Route.useLoaderData()} folder={folder} />
    </main>
  </>;
}
