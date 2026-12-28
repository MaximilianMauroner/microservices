import { createFileRoute } from "@tanstack/react-router";
import { handleFeedCopy } from "../../../../products/feed-copy/http.js";
import { getPlatformRuntime } from "../../../runtime.js";

async function feedCopy({ request }: { request: Request }) {
  return handleFeedCopy(request, (await getPlatformRuntime()).feedCopy);
}

export const Route = createFileRoute("/api/feed-copy/$")({
  server: { handlers: { GET: feedCopy, POST: feedCopy, PUT: feedCopy } }
});
