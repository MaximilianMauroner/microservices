export const DEFAULT_JELLYFIN_SERVER = "https://jellyfin.mauroner.net";

/** Accept the server root, a reverse-proxy base path, or the Jellyfin web home. */
export function jellyfinServer(input: string): string | null {
  try {
    const url = new URL(input.trim());
    if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) return null;
    const base = url.pathname.replace(/\/+$/, "").replace(/\/web(?:\/index\.html)?$/, "");
    if (base.includes("//") || /%2f|%5c/i.test(base)) return null;
    return url.origin + base;
  } catch { return null; }
}
