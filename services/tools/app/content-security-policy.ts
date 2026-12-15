/** Builds the document policy while allowing Vite to inject styles in development. */
export function documentContentSecurityPolicy(
  nonce: string,
  development: boolean,
  connectOrigins: readonly string[] = [],
  allowHttpsImages = false,
  /** Watch Together plays YouTube embeds and https video files. */
  allowVideoEmbeds = false
): string {
  const styleSources = development
    ? "'self' 'unsafe-inline'"
    : `'self' 'nonce-${nonce}'`;

  const connectSources = ["'self'", ...connectOrigins].join(" ");
  const imageSources = ["'self'", "data:", ...(allowHttpsImages ? ["https:"] : allowVideoEmbeds ? ["https://i.ytimg.com"] : [])].join(" ");
  // The room can be added to a home screen as an app, which needs its manifest.
  const videoSources = allowVideoEmbeds ? "; frame-src https://www.youtube-nocookie.com; media-src https:; manifest-src 'self'" : "";
  return `default-src 'none'; style-src ${styleSources}; style-src-attr 'unsafe-inline'; script-src 'self' 'nonce-${nonce}'; connect-src ${connectSources}; img-src ${imageSources}; font-src 'self'${videoSources}; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`;
}
