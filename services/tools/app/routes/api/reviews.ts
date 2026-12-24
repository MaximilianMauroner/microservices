import { createFileRoute } from "@tanstack/react-router";
import { handleReviews } from "../../../products/reviews/http.js";
import { getPlatformRuntime } from "../../runtime.js";

async function reviews({ request }: { request: Request }) {
  const { reviews, reviewsAgentToken, publicOrigin } = await getPlatformRuntime();
  return handleReviews(request, { reviews, agentToken: reviewsAgentToken, publicOrigin });
}

export const Route = createFileRoute("/api/reviews")({
  server: { handlers: { GET: reviews, POST: reviews } }
});
