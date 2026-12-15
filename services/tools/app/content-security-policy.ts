import { JELLYFIN_SERVERS } from "../products/watch/jellyfin-servers.js";

/** Builds the document policy while allowing Vite to inject styles in development. */
export function documentContentSecurityPolicy(
  nonce: string,
  development: boolean,
  connectOrigins: readonly string[] = [],
  allowHttpsImages = false,
  /** Watch Together plays YouTube embeds, https video files and videos from its Jellyfin server. */
  allowVideoEmbeds = false
): string {
  const styleSources = development
    ? "'self' 'unsafe-inline'"
    : `'self' 'nonce-${nonce}'`;

  // Watch rooms sign in to Jellyfin, browse it and fetch its stream playlists from the page itself.
  const connectSources = ["'self'", ...connectOrigins, ...(allowVideoEmbeds ? JELLYFIN_SERVERS : [])].join(" ");
  const imageSources = ["'self'", "data:", ...(allowHttpsImages ? ["https:"] : allowVideoEmbeds ? ["https://i.ytimg.com", ...JELLYFIN_SERVERS] : [])].join(" ");
  // The room can be added to a home screen as an app, which needs its manifest. Jellyfin streams
  // that need converting play through Media Source Extensions, which hands the video a blob: URL.
  const videoSources = allowVideoEmbeds ? "; frame-src https://www.youtube-nocookie.com; media-src https: blob:; manifest-src 'self'" : "";
  return `default-src 'none'; style-src ${styleSources}; style-src-attr 'unsafe-inline'; script-src 'self' 'nonce-${nonce}'; connect-src ${connectSources}; img-src ${imageSources}; font-src 'self'${videoSources}; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`;
}
