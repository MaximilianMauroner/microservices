import { createFileRoute } from "@tanstack/react-router";
import { manifestResponse } from "../../../products/watch/manifest.js";

export const Route = createFileRoute("/watch/manifest.webmanifest")({
  server: { handlers: { GET: () => manifestResponse(), HEAD: () => manifestResponse() } }
});
