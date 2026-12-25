import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { requireRouteSession } from "../../../platform/auth/session.js";
import { AppShell } from "../../../platform/ui/components/app-shell.js";
import { isWaiting } from "../../../products/reviews/domain.js";
import { ReviewFeed } from "../../../products/reviews/feed.js";
import { isFolder, type Folder } from "../../../products/reviews/inbox.js";
import { getReviewFeed } from "../../../products/reviews/server-functions.js";
import { setWaitingCount } from "../../../products/reviews/waiting-count.js";

async function loadFeed() {
  const startedAt = Date.now();
  return { ...await getReviewFeed(), startedAt };
}

export const Route = createFileRoute("/reviews/")({
  validateSearch: (search: Record<string, unknown>): { folder?: Folder } => isFolder(search.folder) && search.folder !== "inbox" ? { folder: search.folder } : {},
  beforeLoad: ({ location }) => requireRouteSession(location.href),
  loader: loadFeed,
  // The answers in it are drafts that change on the page, so a later visit never starts from an old copy.
  gcTime: 0,
  head: () => ({ meta: [{ title: "Reviews — Mauroner Tools" }] }),
  component: ReviewsPage
});

function ReviewsPage() {
  const { folder = "inbox" } = Route.useSearch();
  const loaded = Route.useLoaderData();
  const [newer, setNewer] = useState(loaded);
  /** Loading the route again would replace the page with an error when the connection drops, with everything that Max is writing. */
  async function reload() {
    const next = await loadFeed();
    setNewer((before) => before.startedAt > next.startedAt ? before : next);
  }
  const feed = newer.startedAt > loaded.startedAt ? newer : loaded;
  useEffect(() => { setWaitingCount(feed.rounds.filter(isWaiting).length); }, [feed]);
  useEffect(() => () => setWaitingCount(undefined), []);
  return <>
    <AppShell product="Reviews" />
    <main id="main" className="tools-page pt-0!">
      <ReviewFeed feed={feed} folder={folder} reload={reload} />
    </main>
  </>;
}
