/** A short link maps one slug under `/s/` to an absolute http(s) address. */
export type ShortLink = Readonly<{
  slug: string;
  targetUrl: string;
  note: string;
  enabled: boolean;
  /** An enabled link opens from this moment on. Without it, the link opens at once. */
  publishAt?: string;
  clicks: number;
  lastClickedAt?: string;
  createdAt: string;
  updatedAt: string;
}>;

export type DailyVisits = Readonly<{ day: string; visits: number }>;
/** A link with one entry per day for the last 30 days, oldest first. */
export type ShortLinkWithVisits = ShortLink & Readonly<{ recent: readonly DailyVisits[] }>;

export type ShortLinkInput = Readonly<{ slug: string; targetUrl: string; note: string; enabled: boolean; publishAt?: string }>;

/** An edit. Without `publishAt` or `enabled` the stored value stays; a `null` publish time removes it. */
export type ShortLinkUpdate = Omit<ShortLinkInput, "publishAt" | "enabled"> & Readonly<{ enabled?: boolean; publishAt?: string | null }>;

export const SHORT_LINK_PATH = "/s";
export const SLUG_PATTERN = /^[a-z0-9](?:[a-z0-9_-]{0,62})$/;
const MAX_TARGET_LENGTH = 2048;
const MAX_NOTE_LENGTH = 200;

export class ShortLinkInputError extends Error {}

export const VISIT_DAYS = 30;
const visitDayFormatter = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Vienna", year: "numeric", month: "2-digit", day: "2-digit" });

/** The Vienna calendar day of a moment, as `YYYY-MM-DD`. */
export function visitDay(at: Date): string {
  return visitDayFormatter.format(at);
}

/** The last 30 Vienna days up to `now`, oldest first. */
export function recentVisitDays(now: Date): string[] {
  const today = Date.parse(`${visitDay(now)}T00:00:00Z`);
  return Array.from({ length: VISIT_DAYS }, (_, index) => new Date(today - (VISIT_DAYS - 1 - index) * 86_400_000).toISOString().slice(0, 10));
}

/** Chat apps and search engines load a link to preview or index it. That is not a visit. "Cubot" is a phone brand. */
const ROBOT = /(?<!cu)bot\b|crawler|spider|facebookexternalhit|facebookcatalog|meta-externalagent|^whatsapp\/|skypeuripreview|slack-imgproxy|embedly/i;

export function isRobot(userAgent: string | null): boolean {
  return ROBOT.test(userAgent ?? "");
}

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

export function parseShortLinkInput(input: { slug: unknown; targetUrl: unknown; note?: unknown; enabled?: unknown; publishAt?: unknown }, publicOrigin?: string): ShortLinkInput {
  const note = String(input.note ?? "").trim();
  if (note.length > MAX_NOTE_LENGTH) throw new ShortLinkInputError(`The note is longer than ${MAX_NOTE_LENGTH} characters.`);
  const publishAt = normalizePublishAt(input.publishAt);
  return { slug: normalizeSlug(input.slug), targetUrl: normalizeTargetUrl(input.targetUrl, publicOrigin), note, enabled: input.enabled !== false, ...(publishAt ? { publishAt } : {}) };
}

/** Keeps "not sent" apart from "removed", so a page that never saw a schedule cannot clear it and publish the link early. */
export function parseShortLinkUpdate(input: Parameters<typeof parseShortLinkInput>[0], publicOrigin?: string): ShortLinkUpdate {
  const { publishAt, enabled, ...fields } = parseShortLinkInput(input, publicOrigin);
  return {
    ...fields,
    ...(input.enabled === undefined ? {} : { enabled }),
    ...(input.publishAt === undefined ? {} : { publishAt: publishAt ?? null })
  };
}

/** Takes only a UTC timestamp, so the server's own time zone never shifts the moment the admin picked. */
function normalizePublishAt(value: unknown): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const at = typeof value === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value) ? new Date(value) : undefined;
  if (!at || Number.isNaN(at.getTime())) throw new ShortLinkInputError("Enter a valid publish date and time.");
  return at.toISOString();
}

/** Whether the link is on but its publish time is still ahead. */
export function isScheduled(link: Pick<ShortLink, "enabled" | "publishAt">, now = new Date()): boolean {
  return link.enabled && link.publishAt !== undefined && Date.parse(link.publishAt) > now.getTime();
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
