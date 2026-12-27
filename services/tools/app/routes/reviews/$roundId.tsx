import { createFileRoute } from "@tanstack/react-router";
import { requireRouteSession } from "../../../platform/auth/session.js";
import { AppShell } from "../../../platform/ui/components/app-shell.js";
import { saveAllDrafts } from "../../../products/reviews/drafts.js";
import { getReviewRound } from "../../../products/reviews/server-functions.js";
import { ReviewRoundPage } from "../../../products/reviews/round.js";

export const Route = createFileRoute("/reviews/$roundId")({
  beforeLoad: ({ location }) => requireRouteSession(location.href),
  loader: async ({ params }) => { await saveAllDrafts(); return getReviewRound({ data: { id: params.roundId } }); },
  // Its drafts change on the page, so a visit never starts from an old copy.
  gcTime: 0,
  preload: false,
  head: ({ loaderData }) => ({ meta: [{ title: `${loaderData?.round.title ?? "Review"} — Mauroner Tools` }] }),
  component: RoundPage
});

function RoundPage() {
  const { round, history } = Route.useLoaderData();
  return <>
    <AppShell product="Reviews" />
    {/* A sent round starts from its saved answers again, so nothing typed before stays on screen. */}
    <ReviewRoundPage key={`${round.id}:${round.state}`} round={round} history={history} />
  </>;
}
