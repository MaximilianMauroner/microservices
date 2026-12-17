import { createFileRoute } from "@tanstack/react-router";
import { handleShortLink } from "../../../products/links/redirect-handler.js";
import type { PlatformRouteInput } from "../../../platform/route-handlers.js";

const redirect = ({ request, context, params }: PlatformRouteInput) =>
  handleShortLink(request, params.slug ?? "", context.runtime.shortLinks.resolve);

export const Route = createFileRoute("/s/$slug")({
  server: { handlers: { GET: redirect, HEAD: redirect } }
});
