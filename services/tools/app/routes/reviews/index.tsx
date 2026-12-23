import { createFileRoute } from "@tanstack/react-router";
import { requireRouteSession } from "../../../platform/auth/session.js";
import { AppShell } from "../../../platform/ui/components/app-shell.js";
import { PageHeader } from "../../../platform/ui/components/page-header.js";
import { getReviewInbox } from "../../../products/reviews/server-functions.js";
import { ReviewInbox } from "../../../products/reviews/inbox.js";

export const Route = createFileRoute("/reviews/")({
  beforeLoad: ({ location }) => requireRouteSession(location.href),
  loader: () => getReviewInbox(),
  head: () => ({ meta: [{ title: "Reviews — Mauroner Tools" }] }),
  component: ReviewsPage
});

function ReviewsPage() {
  const rounds = Route.useLoaderData();
  const open = rounds.filter((round) => round.state === "open").length;
  return <>
    <AppShell product="Reviews" />
    <main id="main" className="tools-page">
      <PageHeader title="Reviews" facts={open ? `${open} waiting for you` : "Nothing waits for you"} />
      <ReviewInbox rounds={rounds} />
    </main>
  </>;
}
