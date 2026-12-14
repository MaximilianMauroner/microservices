import { createDocumentChanges } from "../documents/changes.js";
import { createYouTubeComments } from "./comments.js";
import { createWatchHandler, type TitleLookup } from "./http.js";
import { createIceServers, type RelayConfig } from "./relay.js";
import { createWatchRepository, WATCH_CHANNEL } from "./repository.js";

/** Reads a YouTube title from its public oEmbed endpoint. Other links keep their file name. */
const youtubeTitle: TitleLookup = async (url) => {
  if (!url.startsWith("https://www.youtube.com/watch?v=")) return undefined;
  const response = await fetch(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(url)}`, { signal: AbortSignal.timeout(3000), redirect: "error" });
  if (!response.ok) return undefined;
  const body = await response.json() as { title?: unknown };
  return typeof body.title === "string" ? body.title : undefined;
};

export function createWatchTogether(databaseUrl: string, publicOrigin: string, relay: RelayConfig = {}) {
  const repository = createWatchRepository(databaseUrl);
  const changes = createDocumentChanges(databaseUrl, WATCH_CHANNEL);
  return {
    handle: createWatchHandler(repository, changes, publicOrigin, youtubeTitle, createYouTubeComments(), createIceServers(relay)),
    readiness: repository.readiness,
    async close() {
      await changes.close();
      await repository.close();
    },
  };
}
