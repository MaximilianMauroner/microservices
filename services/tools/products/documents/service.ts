import { createMarkdownShareRepository } from "./repository.js";
import { createDocumentChanges } from "./changes.js";
import { createShareHandler } from "./http.js";

export function createDocumentShare(databaseUrl: string, publicOrigin: string, creator: (request: Request) => Promise<string>) {
  const repository = createMarkdownShareRepository(databaseUrl);
  const changes = createDocumentChanges(databaseUrl);
  return {
    handle: createShareHandler(repository, changes, publicOrigin, creator),
    owner: repository.owner,
    readiness: repository.readiness,
    async close() {
      await changes.close();
      await repository.close();
    },
  };
}
