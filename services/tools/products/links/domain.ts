/** A short link maps one slug under `/s/` to an absolute http(s) address. */
export type ShortLink = Readonly<{
  slug: string;
  targetUrl: string;
  note: string;
  enabled: boolean;
  clicks: number;
  lastClickedAt?: string;
  createdAt: string;
  updatedAt: string;
}>;

export type ShortLinkInput = Readonly<{ slug: string; targetUrl: string; note: string; enabled: boolean }>;

export const SHORT_LINK_PATH = "/s";
export const SLUG_PATTERN = /^[a-z0-9](?:[a-z0-9_-]{0,62})$/;
const MAX_TARGET_LENGTH = 2048;
const MAX_NOTE_LENGTH = 200;

export class ShortLinkInputError extends Error {}

/** Slugs are case-insensitive, so `/s/NAT27_WOW` opens the same link as `/s/nat27_wow`. */
export function normalizeSlug(value: unknown): string {
  const slug = String(value ?? "").trim().toLowerCase();
  if (!SLUG_PATTERN.test(slug)) {
    throw new ShortLinkInputError("Use 1 to 63 lowercase letters, digits, hyphens or underscores, starting with a letter or digit.");
  }
  return slug;
}

export function normalizeTargetUrl(value: unknown, publicOrigin?: string): string {
  const raw = String(value ?? "").trim();
  if (!raw) throw new ShortLinkInputError("Enter the address the link opens.");
  if (raw.length > MAX_TARGET_LENGTH) throw new ShortLinkInputError(`The address is longer than ${MAX_TARGET_LENGTH} characters.`);
  let url: URL;
  try { url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(raw) ? raw : `https://${raw}`); }
  catch { throw new ShortLinkInputError("Enter a full web address, such as example.com/page."); }
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new ShortLinkInputError("The address must be a web page that starts with http or https.");
  if (url.username || url.password) throw new ShortLinkInputError("The address must not contain a user name or password.");
  if (publicOrigin && sameSite(url, new URL(publicOrigin)) && isShortLinkPath(url.pathname)) {
    throw new ShortLinkInputError("A short link cannot point to another short link.");
  }
  return url.toString();
}

export function parseShortLinkInput(input: { slug: unknown; targetUrl: unknown; note?: unknown; enabled?: unknown }, publicOrigin?: string): ShortLinkInput {
  const note = String(input.note ?? "").trim();
  if (note.length > MAX_NOTE_LENGTH) throw new ShortLinkInputError(`The note is longer than ${MAX_NOTE_LENGTH} characters.`);
  return { slug: normalizeSlug(input.slug), targetUrl: normalizeTargetUrl(input.targetUrl, publicOrigin), note, enabled: input.enabled !== false };
}

export function isShortLinkPath(pathname: string): boolean {
  return /^\/s\/[^/]+\/?$/i.test(pathname);
}

/** The site answers with and without `www.`, so both count as the same site. */
function sameSite(a: URL, b: URL) {
  const host = (url: URL) => url.hostname.replace(/^www\./, "");
  return host(a) === host(b);
}

export function shortLinkUrl(publicOrigin: string, slug: string): string {
  return `${publicOrigin.replace(/\/$/, "")}${SHORT_LINK_PATH}/${slug}`;
}
