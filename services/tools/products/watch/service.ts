import { createDocumentChanges } from "../documents/changes.js";
import { createYouTubeComments } from "./comments.js";
import { createWatchHandler, type SessionCheck, type TitleLookup } from "./http.js";
import { createIceServers, type RelayConfig } from "./relay.js";
import { createYouTubeLookup } from "./youtube.js";
import { createWatchRepository, WATCH_CHANNEL } from "./repository.js";

export function createWatchTogether(databaseUrl: string, publicOrigin: string, relay: RelayConfig = {}, hasSession: SessionCheck = async () => false) {
  const repository = createWatchRepository(databaseUrl);
  const changes = createDocumentChanges(databaseUrl, WATCH_CHANNEL);
  const youtube = createYouTubeLookup();
  /** YouTube links get their title and length from YouTube. Other links keep their file name. */
  const videoFacts: TitleLookup = async (url) => {
    const videoId = url.startsWith("https://www.youtube.com/watch?v=") ? url.slice("https://www.youtube.com/watch?v=".length) : null;
    return videoId ? youtube.video(videoId) : undefined;
  };
  return {
    handle: createWatchHandler(repository, changes, publicOrigin, videoFacts, createYouTubeComments(), createIceServers(relay), youtube.playlist, hasSession),
    readiness: repository.readiness,
    async close() {
      await changes.close();
      await repository.close();
    },
  };
}
