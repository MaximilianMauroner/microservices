import { createFileRoute } from "@tanstack/react-router";
import type { PlatformRouteInput } from "../../../../../platform/route-handlers.js";

const handle = ({ request, context }: PlatformRouteInput) => context.runtime.watch.handle(request);
export const Route = createFileRoute("/api/watch/rooms/$")({
  server: { handlers: { GET: handle, POST: handle } }
});
