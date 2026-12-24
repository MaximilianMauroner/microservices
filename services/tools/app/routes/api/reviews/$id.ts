import { createFileRoute } from "@tanstack/react-router";
import { handleReview } from "../../../../products/reviews/http.js";
import { getPlatformRuntime } from "../../../runtime.js";

async function review({ request, params }: { request: Request; params: { id: string } }) {
  const { reviews, reviewsAgentToken, publicOrigin } = await getPlatformRuntime();
  return handleReview(request, params.id, { reviews, agentToken: reviewsAgentToken, publicOrigin });
}

export const Route = createFileRoute("/api/reviews/$id")({
  server: { handlers: { GET: review, POST: review } }
});
