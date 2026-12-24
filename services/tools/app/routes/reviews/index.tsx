import { createFileRoute, useRouter } from "@tanstack/react-router";
import { requireRouteSession } from "../../../platform/auth/session.js";
import { AppShell } from "../../../platform/ui/components/app-shell.js";
import { PageHeader } from "../../../platform/ui/components/page-header.js";
import { useRefresh } from "../../../platform/ui/lib/use-refresh.js";
import { isWaiting } from "../../../products/reviews/domain.js";
import { getReviewInbox } from "../../../products/reviews/server-functions.js";
import { ReviewInbox } from "../../../products/reviews/inbox.js";

/** Agents post at any time, so a new round shows up while the inbox is open. */
const REFRESH_MS = 10_000;

export const Route = createFileRoute("/reviews/")({
  beforeLoad: ({ location }) => requireRouteSession(location.href),
  loader: () => getReviewInbox(),
  head: () => ({ meta: [{ title: "Reviews — Mauroner Tools" }] }),
  component: ReviewsPage
});

function ReviewsPage() {
  const router = useRouter();
  const rounds = Route.useLoaderData();
  useRefresh(() => void router.invalidate(), REFRESH_MS);
  const open = rounds.filter(isWaiting).length, later = rounds.filter((round) => round.state === "open" && round.later).length;
  return <>
    <AppShell product="Reviews" />
    <main id="main" className="tools-page">
      <PageHeader title="Reviews" facts={`${open ? `${open} waiting for you` : "Nothing waits for you"}${later ? ` · ${later} for later` : ""}`} />
      <ReviewInbox rounds={rounds} />
    </main>
  </>;
}
