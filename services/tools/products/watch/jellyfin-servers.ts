/**
 * Jellyfin servers that rooms may play from. Each viewer's browser signs in to the server and
 * streams from it directly, so the page's security policy must allow exactly these origins.
 */
export const JELLYFIN_SERVERS: readonly string[] = ["https://jellyfin.mauroner.net"];

export function isJellyfinServer(origin: string): boolean {
  return JELLYFIN_SERVERS.includes(origin);
}
